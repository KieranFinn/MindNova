"""区域的演化记录：只往后加，删掉区域时一起删。"""

import json

from sqlalchemy import delete, insert, select

from domain.datetime_utils import naive_utc
from domain.history import Step
from domain.semantic import outline
from infra.db import DBSemanticRelation as Edge
from infra.db import DBDiagram, DBStep, DBGraphView
from infra.repositories.graph_views import GraphViewRepository
from infra.repositories.base import SQLiteRepository


class HistoryRepository(SQLiteRepository):
    async def diagram_outlines(self, region_id: str) -> list:
        rows = await self.db.execute(
            select(DBDiagram.id, DBDiagram.node_id, DBDiagram.template, DBDiagram.created_at)
            .where(DBDiagram.region_id == region_id).order_by(DBDiagram.created_at)
        )
        return [tuple(row) for row in rows]

    async def views(self, region_id: str) -> list:
        names = await self.db.scalars(select(DBGraphView.view).where(DBGraphView.region_id == region_id))
        repo = GraphViewRepository(self.db)
        return [await repo.get(region_id, name) for name in names]

    async def relation_outlines(self, region_id: str) -> list[dict[str, object]]:
        rows = await self.db.execute(
            select(Edge.id, Edge.from_id, Edge.to_id, Edge.kind, Edge.status, Edge.version)
            .where(Edge.region_id == region_id).order_by(Edge.id)
        )
        return [outline(*row) for row in rows]

    async def append(self, steps: list[Step]) -> None:
        # 按顺序逐行插入，序号和先后一致
        rows = [
            {
                "region_id": step.region_id,
                "kind": step.kind,
                "node_id": step.node_id,
                "data": json.dumps(step.data, ensure_ascii=False),
                "inferred": step.inferred,
                "created_at": naive_utc(step.at),
            }
            for step in steps
        ]
        if rows:
            await self.db.execute(insert(DBStep), rows)

    async def list_by_region(self, region_id: str) -> list[Step]:
        result = await self.db.execute(
            select(DBStep.seq, DBStep.kind, DBStep.node_id, DBStep.data, DBStep.inferred, DBStep.created_at)
            .where(DBStep.region_id == region_id)
            .order_by(DBStep.seq)
        )
        return [
            Step(region_id, row.kind, row.created_at, row.node_id, json.loads(row.data), bool(row.inferred), row.seq)
            for row in result.all()
        ]

    async def delete_by_region(self, region_id: str) -> None:
        await self.db.execute(delete(DBStep).where(DBStep.region_id == region_id))
        await self._flush()
