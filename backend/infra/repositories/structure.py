"""区域、节点、图谱坐标。"""

import math
from datetime import datetime

from sqlalchemy import delete, select, update

from domain.analysis import LayoutPosition
from domain.node import Node
from domain.region import Region
from infra.db import DBLayout, DBNode, DBRegion
from infra.repositories.base import SQLiteRepository


class RegionRepository(SQLiteRepository):
    async def save(self, region: Region) -> None:
        self.db.add(DBRegion(**region.__dict__))
        await self._flush()

    async def get_by_id(self, region_id: str, *, for_update: bool = False) -> Region | None:
        if for_update:
            # SQLite 没有 SELECT FOR UPDATE。先取得写锁，再读取决定结构变更的当前值。
            await self.db.execute(update(DBRegion).where(DBRegion.id == region_id).values(name=DBRegion.name))
        result = await self.db.execute(select(DBRegion).where(DBRegion.id == region_id))
        row = result.scalar_one_or_none()
        return self._to_domain(row) if row else None

    async def list_all(self) -> list[Region]:
        result = await self.db.execute(select(DBRegion).order_by(DBRegion.created_at, DBRegion.id))
        return [self._to_domain(row) for row in result.scalars().all()]

    async def update_details(self, region: Region) -> None:
        await self.db.execute(
            update(DBRegion).where(DBRegion.id == region.id).values(
                name=region.name,
                description=region.description,
            )
        )
        await self._flush()

    async def replace_root(self, region_id: str, expected_id: str, new_id: str) -> bool:
        result = await self.db.execute(
            update(DBRegion)
            .where(DBRegion.id == region_id, DBRegion.root_node_id == expected_id)
            .values(root_node_id=new_id)
        )
        return result.rowcount == 1

    async def touch(self, region_id: str, at: datetime) -> None:
        await self.db.execute(update(DBRegion).where(DBRegion.id == region_id).values(last_active_at=at))
        await self._flush()

    async def delete(self, region_id: str) -> None:
        await self.db.execute(delete(DBRegion).where(DBRegion.id == region_id))
        await self._flush()

    @staticmethod
    def _to_domain(row: DBRegion) -> Region:
        return Region(
            id=row.id,
            name=row.name,
            description=row.description,
            root_node_id=row.root_node_id,
            created_at=row.created_at,
            color=row.color,
            last_active_at=row.last_active_at,
        )


class NodeRepository(SQLiteRepository):
    async def save(self, node: Node) -> None:
        self.db.add(DBNode(**node.__dict__))
        await self._flush()

    async def get_by_id(self, node_id: str, *, for_update: bool = False) -> Node | None:
        if for_update:
            await self.db.execute(update(DBNode).where(DBNode.id == node_id).values(depth=DBNode.depth))
        result = await self.db.execute(select(DBNode).where(DBNode.id == node_id))
        row = result.scalar_one_or_none()
        return self._to_domain(row) if row else None

    async def get_by_region(self, region_id: str) -> list[Node]:
        result = await self.db.execute(
            select(DBNode).where(DBNode.region_id == region_id).order_by(DBNode.created_at, DBNode.id)
        )
        return [self._to_domain(row) for row in result.scalars().all()]

    async def update_title(self, node: Node) -> None:
        await self.db.execute(update(DBNode).where(DBNode.id == node.id).values(title=node.title))
        await self._flush()

    async def attach_roots(self, region_id: str, parent_id: str) -> None:
        await self.db.execute(
            update(DBNode).where(DBNode.region_id == region_id, DBNode.parent_id.is_(None))
            .values(parent_id=parent_id)
        )
        await self.db.execute(update(DBNode).where(DBNode.region_id == region_id).values(depth=DBNode.depth + 1))
        await self._flush()

    async def confirm_virtual(self, node_id: str) -> bool:
        result = await self.db.execute(
            update(DBNode).where(DBNode.id == node_id, DBNode.virtual.is_(True))
            .values(virtual=False, suggested_question=None)
        )
        return result.rowcount == 1

    async def move(self, node_id: str, region_id: str, at: datetime) -> None:
        await self.db.execute(
            update(DBNode).where(DBNode.id == node_id).values(region_id=region_id, created_at=at)
        )
        await self._flush()

    async def touch(self, node_id: str, at: datetime) -> None:
        await self.db.execute(update(DBNode).where(DBNode.id == node_id).values(last_active_at=at))
        await self._flush()

    async def delete_many(self, node_ids: list[str]) -> None:
        if node_ids:
            await self.db.execute(delete(DBNode).where(DBNode.id.in_(node_ids)))
            await self._flush()

    async def delete(self, node_id: str) -> None:
        await self.delete_many([node_id])

    @staticmethod
    def _to_domain(row: DBNode) -> Node:
        return Node(
            id=row.id,
            region_id=row.region_id,
            parent_id=row.parent_id,
            title=row.title,
            depth=row.depth,
            created_at=row.created_at,
            fork_message_id=row.fork_message_id,
            legacy_unanchored=bool(row.legacy_unanchored),
            virtual=bool(row.virtual),
            suggested_question=row.suggested_question,
            abstraction_reason=row.abstraction_reason,
            last_active_at=row.last_active_at,
        )


class LayoutRepository(SQLiteRepository):
    async def list_by_region(self, region_id: str) -> list[LayoutPosition]:
        result = await self.db.execute(select(DBLayout).where(DBLayout.region_id == region_id))
        return [LayoutPosition(row.region_id, row.node_id, row.x, row.y) for row in result.scalars().all()]

    async def upsert_many(self, positions: list[LayoutPosition]) -> None:
        for position in positions:
            if not math.isfinite(position.x) or not math.isfinite(position.y):
                raise ValueError("Coordinates must be finite")
            row = await self.db.get(DBLayout, (position.region_id, position.node_id))
            if row:
                row.x = position.x
                row.y = position.y
            else:
                self.db.add(DBLayout(**position.__dict__))
        await self._flush()

    async def delete_by_region(self, region_id: str) -> None:
        await self.db.execute(delete(DBLayout).where(DBLayout.region_id == region_id))
        await self._flush()

    async def delete_by_nodes(self, node_ids: list[str]) -> None:
        if node_ids:
            await self.db.execute(delete(DBLayout).where(DBLayout.node_id.in_(node_ids)))
            await self._flush()
