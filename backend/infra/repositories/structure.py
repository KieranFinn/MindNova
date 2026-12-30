"""区域、节点和它们之间的线、图谱坐标。"""

import json
import math
from collections import defaultdict
from datetime import datetime
from typing import Iterable

from sqlalchemy import ColumnElement, delete, insert, literal_column, or_, select, update

from domain.analysis import LayoutPosition
from domain.link import Link
from domain.node import Node, Placement
from domain.region import Region
from domain.storage import RegionUsage, StorageUsage
from infra.db import DBEdge, DBKnowledgePoint, DBLayout, DBLink, DBMerge, DBMergeMember, DBNode, DBOperation, DBPlacement, DBRegion
from infra.repositories.base import SQLiteRepository
from infra.schema import DBPractice, DBPracticeCase
from infra.repositories.relations import delete_relations
from infra.repositories.figures import delete_figures
from infra.repositories.node_basis import delete_basis
from infra.db import DBCapsuleAdoption, DBDiagram, DBStep
from infra.repositories.graph_views import delete_views, remove_view_members
from infra.repositories.storage import reclaim_space, region_usage, storage_usage


class RegionRepository(SQLiteRepository):
    async def storage_usage(self) -> StorageUsage:
        return await storage_usage(self.db)

    async def region_usage(self, region_id: str) -> RegionUsage | None:
        return next(iter(await region_usage(self.db, region_id)), None)

    async def reclaim_space(self) -> None:
        await reclaim_space(self.db)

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
        # V1 迁入的关系、知识点可能只有区域归属，不能只靠节点级联清除。
        for table in (DBEdge, DBKnowledgePoint):
            await self.db.execute(delete(table).where(table.region_id == region_id))
        await self.db.execute(delete(DBCapsuleAdoption).where(DBCapsuleAdoption.region_id == region_id))
        await self.db.execute(delete(DBOperation).where(DBOperation.region_id == region_id))
        await delete_views(self.db, region_id)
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


# 节点上的这几项记在别的表里
_ELSEWHERE = {"sources", "merge_id", "locked_by", "placement", "adoption_version", "has_references"}


class NodeRepository(SQLiteRepository):
    async def save(self, node: Node) -> None:
        self.db.add(DBNode(**{key: value for key, value in node.__dict__.items() if key not in _ELSEWHERE}))
        await self._flush()
        await self._connect(node.region_id, node.sources)

    async def _connect(self, region_id: str, links: Iterable[Link]) -> None:
        rows = [{"region_id": region_id, **link.__dict__} for link in links]
        if rows:
            await self.db.execute(insert(DBLink), rows)

    async def _links(self, condition: ColumnElement[bool]) -> dict[str, tuple[Link, ...]]:
        """按目标分好组的线，先连的在前。"""
        rows = await self.db.execute(
            select(DBLink.source_id, DBLink.target_id, DBLink.kind, DBLink.through)
            .where(condition).order_by(literal_column("links.rowid"))
        )
        groups: defaultdict[str, list[Link]] = defaultdict(list)
        for row in rows.all():
            groups[row.target_id].append(Link(*row))
        return {key: tuple(links) for key, links in groups.items()}

    async def get_by_id(self, node_id: str, *, for_update: bool = False) -> Node | None:
        if for_update:
            await self.db.execute(update(DBNode).where(DBNode.id == node_id).values(depth=DBNode.depth))
        result = await self.db.execute(self._with_adoption().where(DBNode.id == node_id))
        found = result.one_or_none()
        if found is None:
            return None
        row, version = found
        links = await self._links(DBLink.target_id == node_id)
        merges = await self._merges(DBMerge.result_id == node_id, DBMergeMember.node_id == node_id)
        return self._to_domain(row, links, *merges, await self._aside(DBPlacement.node_id == node_id), version)

    @staticmethod
    def _with_adoption():
        return select(DBNode, DBCapsuleAdoption.step_seq).outerjoin(
            DBCapsuleAdoption, (DBCapsuleAdoption.node_id == DBNode.id)
            & (DBCapsuleAdoption.region_id == DBNode.region_id) & DBCapsuleAdoption.returned_by.is_(None),
        ).execution_options(populate_existing=True)

    async def get_by_region(self, region_id: str) -> list[Node]:
        result = await self.db.execute(
            self._with_adoption().where(DBNode.region_id == region_id).order_by(DBNode.created_at, DBNode.id)
        )
        links = await self._links(DBLink.region_id == region_id)
        merges = await self._merges(DBMerge.region_id == region_id, DBMergeMember.region_id == region_id)
        aside = await self._aside(DBPlacement.region_id == region_id)
        return [self._to_domain(row, links, *merges, aside, version) for row, version in result.all()]

    async def _merges(self, results: ColumnElement[bool], members: ColumnElement[bool]) -> tuple[dict[str, str], dict[str, str]]:
        """哪些节点是融合长出来的，哪些正作为来源被占着。各自对应融合的编号。"""
        born = await self.db.execute(select(DBMerge.result_id, DBMerge.id).where(results))
        held = await self.db.execute(
            select(DBMergeMember.node_id, DBMergeMember.merge_id).where(members, DBMergeMember.role == "source")
        )
        return {row[0]: row[1] for row in born.all()}, {row[0]: row[1] for row in held.all()}

    async def _aside(self, condition: ColumnElement[bool]) -> set[str]:
        rows = await self.db.execute(select(DBPlacement.node_id).where(condition))
        return set(rows.scalars().all())

    async def place(self, node: Node, placement: Placement) -> None:
        await self.db.execute(delete(DBPlacement).where(DBPlacement.node_id == node.id))
        if placement == "independent":
            await self.db.execute(insert(DBPlacement), [{"node_id": node.id, "region_id": node.region_id}])
        await self._flush()

    async def update_title(self, node: Node) -> None:
        await self.db.execute(update(DBNode).where(DBNode.id == node.id).values(title=node.title))
        await self._flush()

    async def has_children(self, node_ids: tuple[str, ...]) -> bool:
        return await self.db.scalar(select(DBNode.id).where(DBNode.parent_id.in_(node_ids)).limit(1)) is not None

    async def detached_from(self, node: Node, parent_id: str) -> bool:
        """只允许撤销最近的独立操作，旧收纳或已删除的同编号节点不能沿用。"""
        result = await self.db.execute(select(DBStep.kind, DBStep.data).where(
            DBStep.region_id == node.region_id, DBStep.node_id == node.id,
            DBStep.kind.in_(("reparent", "root", "delete", "capsule", "capsule_return")),
        ).order_by(DBStep.seq.desc()).limit(1))
        row = result.first()
        if not row or row.kind != "reparent":
            return False
        try:
            data = json.loads(row.data)
        except (TypeError, ValueError, RecursionError):
            return False
        return isinstance(data, dict) and data.get("before") == parent_id and "parent" in data and data["parent"] is None

    async def reparent(self, node: Node, parent_id: str | None, depth: int) -> None:
        # 只能移除服务层已经核对过、没有读取权限的旧上层线。绝不改写 branch 和 merge。
        if node.parent_id:
            await self.db.execute(delete(DBLink).where(
                DBLink.region_id == node.region_id, DBLink.source_id == node.parent_id,
                DBLink.target_id == node.id, DBLink.kind == "lift", DBLink.through.is_(None),
            ))
        if parent_id:
            await self._connect(node.region_id, [Link(parent_id, node.id, "lift")])
        await self.db.execute(update(DBNode).where(
            DBNode.id == node.id, DBNode.region_id == node.region_id,
        ).values(parent_id=parent_id, depth=depth))
        await self._flush()

    async def attach_roots(self, region_id: str, parent_id: str) -> None:
        """全部起点归到新的上层名下。对话各是各的，所以线上不带对话。"""
        roots = await self.db.execute(select(DBNode.id).where(DBNode.region_id == region_id, DBNode.parent_id.is_(None)))
        await self._connect(region_id, [Link(parent_id, root_id, "lift") for root_id in roots.scalars().all()])
        await self.db.execute(
            update(DBNode).where(DBNode.region_id == region_id, DBNode.parent_id.is_(None))
            .values(parent_id=parent_id, depth=1)
        )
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
            await delete_relations(self.db, node_ids)
            await delete_basis(self.db, node_ids)
            await delete_figures(self.db, node_ids)
            await self.db.execute(delete(DBPracticeCase).where(DBPracticeCase.node_id.in_(node_ids)))
            await self.db.execute(delete(DBPractice).where(DBPractice.node_id.in_(node_ids)))
            await self.db.execute(delete(DBDiagram).where(DBDiagram.node_id.in_(node_ids)))
            await self.db.execute(delete(DBCapsuleAdoption).where(DBCapsuleAdoption.node_id.in_(node_ids)))
            await remove_view_members(self.db, node_ids)
            await self.db.execute(delete(DBLink).where(or_(DBLink.source_id.in_(node_ids), DBLink.target_id.in_(node_ids))))
            await self.db.execute(delete(DBMerge).where(DBMerge.result_id.in_(node_ids)))
            await self.db.execute(delete(DBMergeMember).where(DBMergeMember.node_id.in_(node_ids)))
            await self.db.execute(delete(DBPlacement).where(DBPlacement.node_id.in_(node_ids)))
            await self.db.execute(delete(DBNode).where(DBNode.id.in_(node_ids)))
            await self._flush()

    async def delete(self, node_id: str) -> None:
        await self.delete_many([node_id])

    @staticmethod
    def _to_domain(
        row: DBNode, links: dict[str, tuple[Link, ...]], born: dict[str, str], held: dict[str, str], aside: set[str],
        adoption_version: int | None = None,
    ) -> Node:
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
            sources=links.get(row.id, ()),
            merge_id=born.get(row.id),
            locked_by=held.get(row.id),
            placement="independent" if row.id in aside else "main",
            adoption_version=adoption_version,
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
