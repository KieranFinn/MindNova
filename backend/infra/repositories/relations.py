"""正式关系和忽略偏好分别保存。定位只需要消息编号、原文范围和版本。"""

import json
from collections import defaultdict

from sqlalchemy import delete, insert, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from domain.datetime_utils import naive_utc
from domain.semantic import Dismissal, EvidenceRef, SemanticRelation
from infra.db import DBRelationDismissal as Hidden
from infra.db import DBRelationEvidence as Proof
from infra.db import DBSemanticRelation as Edge
from infra.repositories.base import SQLiteRepository
from infra.repositories.graph_views import prune_views


async def delete_relations(db: AsyncSession, node_ids: list[str]) -> None:
    """删除子树前清掉两端向外的关系，不能把对端一起删掉。"""
    affected = or_(Edge.from_id.in_(node_ids), Edge.to_id.in_(node_ids))
    await db.execute(delete(Proof).where(Proof.relation_id.in_(select(Edge.id).where(affected))))
    await db.execute(delete(Edge).where(affected))
    await db.execute(delete(Hidden).where(or_(Hidden.from_id.in_(node_ids), Hidden.to_id.in_(node_ids))))


class RelationRepository(SQLiteRepository):
    async def get_by_region(self, region_id: str) -> list[SemanticRelation]:
        rows = (await self.db.execute(
            select(Edge).where(Edge.region_id == region_id).order_by(Edge.created_at, Edge.id)
        )).scalars().all()
        if not rows:
            return []
        refs: defaultdict[str, list[EvidenceRef]] = defaultdict(list)
        endpoints = {row.id: {"from": row.from_id, "to": row.to_id} for row in rows}
        anchors = await self.db.execute(
            select(Proof).join(Edge, Proof.relation_id == Edge.id).where(Edge.region_id == region_id)
            .order_by(Proof.relation_id, Proof.side, Proof.ordinal)
        )
        for proof in anchors.scalars():
            key = proof.relation_id
            if key in endpoints and proof.side in endpoints[key]:
                refs[key].append(EvidenceRef(
                    endpoints[key][proof.side], proof.message_id, proof.start, proof.end, proof.revision, proof.exact,
                ))
        return [SemanticRelation(
            **{column.name: getattr(row, column.name) for column in Edge.__table__.columns},
            refs=tuple(refs[row.id]),
        ) for row in rows]

    async def save(self, relation: SemanticRelation) -> None:
        values = {key: value for key, value in vars(relation).items() if key != "refs"}
        values["created_at"] = naive_utc(relation.created_at)
        if relation.version == 1:
            await self.db.execute(insert(Edge), [values])
        else:
            before = await self.db.get(Edge, relation.id)
            if before and before.kind == "hierarchy" and (
                relation.kind != "hierarchy" or relation.status != "active" or before.from_id != relation.from_id
            ):
                await prune_views(self.db, relation.region_id, set(), {relation.id})
            await self.db.execute(update(Edge).where(Edge.id == relation.id).values(**values))
            await self.db.execute(delete(Proof).where(Proof.relation_id == relation.id))
        rows = [
            {
                "relation_id": relation.id, "side": "from" if ref.node_id == relation.from_id else "to",
                "ordinal": index, "message_id": ref.message_id, "start": ref.start, "end": ref.end, "revision": ref.revision,
                "exact": ref.exact,
            }
            for index, ref in enumerate(relation.refs)
        ]
        if rows:
            await self.db.execute(insert(Proof), rows)

    async def remove(self, relation_id: str) -> None:
        before = await self.db.get(Edge, relation_id)
        if before and before.kind == "hierarchy":
            await prune_views(self.db, before.region_id, set(), {relation_id})
        await self.db.execute(delete(Proof).where(Proof.relation_id == relation_id))
        await self.db.execute(delete(Edge).where(Edge.id == relation_id))

    async def dismissals(self, region_id: str) -> list[Dismissal]:
        rows = await self.db.execute(select(Hidden).where(Hidden.region_id == region_id).order_by(Hidden.created_at.desc()))
        return [
            Dismissal(row.id, row.region_id, row.from_id, row.to_id, row.evidence_revision, row.created_at,
                      tuple(EvidenceRef(**ref) for ref in json.loads(row.refs)))
            for row in rows.scalars()
        ]

    async def dismiss(self, item: Dismissal) -> None:
        values = {**vars(item), "created_at": naive_utc(item.created_at), "refs": json.dumps([vars(ref) for ref in item.refs])}
        await self.db.execute(insert(Hidden), [values])

    async def restore(self, dismissal_id: str) -> None:
        await self.db.execute(delete(Hidden).where(Hidden.id == dismissal_id))
