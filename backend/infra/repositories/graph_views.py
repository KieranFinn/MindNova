"""视图与位置和原来的节点归属独立保存。"""
import json
from dataclasses import replace

from sqlalchemy import delete, select
from sqlalchemy.dialects.sqlite import insert

from domain.graph_view import GraphView, Parent, TopicGroup, ViewName
from infra.db import DBGraphPosition, DBGraphView, DBNode
from infra.repositories.base import SQLiteRepository


class GraphViewRepository(SQLiteRepository):
    async def get(self, region_id: str, view: ViewName) -> GraphView:
        row = await self.db.get(DBGraphView, (region_id, view), populate_existing=True)
        if not row:
            return GraphView(region_id, view)
        pos = await self.db.scalars(select(DBGraphPosition).where(
            DBGraphPosition.region_id == region_id, DBGraphPosition.view == view,
        ).order_by(DBGraphPosition.node_id).execution_options(populate_existing=True))
        data = json.loads(row.content)
        return GraphView(
            region_id, view, row.version, data["template"],
            [Parent(**item) for item in data["primary"]], data["pinned"],
            [TopicGroup(**group) for group in data["groups"]],
            {item.node_id: (item.x, item.y) for item in pos}, data["roots"],
        )

    async def save(self, state: GraphView) -> None:
        key = dict(region_id=state.region_id, view=state.view)
        data = dict(version=state.version, content=json.dumps(state.outline(), ensure_ascii=False))
        await self.db.execute(insert(DBGraphView).values(**key, **data).on_conflict_do_update(
            index_elements=["region_id", "view"], set_=data,
        ))
        old = {item.node_id: (item.x, item.y) for item in (await self.db.scalars(
            select(DBGraphPosition).filter_by(**key).execution_options(populate_existing=True)
        ))}
        stale = old.keys() - state.positions.keys()
        if stale:
            await self.db.execute(delete(DBGraphPosition).filter_by(**key).where(DBGraphPosition.node_id.in_(stale)))
        changes = [dict(**key, node_id=node_id, x=point[0], y=point[1])
                   for node_id, point in state.positions.items() if old.get(node_id) != point]
        if changes:
            stmt = insert(DBGraphPosition)
            await self.db.execute(stmt.on_conflict_do_update(
                index_elements=["region_id", "view", "node_id"], set_={"x": stmt.excluded.x, "y": stmt.excluded.y},
            ), changes)
        await self._flush()


async def referenced_by_view(db, region_id: str, node_id: str) -> bool:
    view = await GraphViewRepository(db).get(region_id, "hierarchy")
    return view.refers(node_id)


async def prune_views(db, region_id: str, node_ids: set[str], edges: set[str] | None = None) -> None:
    repo = GraphViewRepository(db)
    for name in ("hierarchy", "network"):
        state = await repo.get(region_id, name)
        cleaned = state.without(node_ids, edges)
        if cleaned != state:
            await repo.save(replace(cleaned, version=state.version + 1))


async def remove_view_members(db, node_ids: list[str]) -> None:
    regions = await db.scalars(select(DBNode.region_id).where(DBNode.id.in_(node_ids)).distinct())
    for key in regions:
        await prune_views(db, key, set(node_ids))


async def delete_views(db, region_id: str) -> None:
    for table in (DBGraphPosition, DBGraphView):
        await db.execute(delete(table).where(table.region_id == region_id))
