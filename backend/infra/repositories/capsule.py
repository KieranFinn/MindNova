"""胶囊身份和回撤保护。只保存步骤号与修订指纹，不复制原文。"""

from sqlalchemy import delete, or_, select, update

from domain.capsule import Adoption
from domain.node import Node
from infra.db import (
    DBCapsuleAdoption, DBDiagram, DBGeneration, DBKnowledgeCard, DBMessage, DBOperation, DBRelationDismissal,
    DBSemanticRelation, DBStep,
)
from infra.repositories.base import SQLiteRepository
from infra.repositories.graph_views import prune_views, referenced_by_view


class AdoptionRepository(SQLiteRepository):
    async def record(self, node: Node, revision: str) -> int:
        # record 与此处在同一写事务中，最新一步必须是刚写下的真实收纳。
        seq = (await self.db.execute(select(DBStep.seq).where(
            DBStep.node_id == node.id, DBStep.region_id == node.region_id,
            DBStep.kind == "capsule", DBStep.inferred.is_(False),
        ).order_by(DBStep.seq.desc()).limit(1))).scalar_one()
        self.db.add(DBCapsuleAdoption(node_id=node.id, region_id=node.region_id, step_seq=seq, revision=revision))
        await self._flush()
        return seq

    async def current(self, node: Node) -> Adoption | None:
        return await self._find(
            DBCapsuleAdoption.node_id == node.id, DBCapsuleAdoption.region_id == node.region_id,
            DBCapsuleAdoption.returned_by.is_(None),
        )

    async def returned(self, request_id: str) -> Adoption | None:
        return await self._find(DBCapsuleAdoption.returned_by == request_id)

    async def _find(self, *conditions) -> Adoption | None:
        row = (await self.db.scalars(select(DBCapsuleAdoption).where(*conditions))).one_or_none()
        return Adoption(row.step_seq, row.node_id, row.region_id, row.revision, row.returned_by) if row else None

    async def close(self, adoption: Adoption, request_id: str) -> None:
        n, r = adoption.node_id, adoption.region_id
        await self.db.execute(update(DBCapsuleAdoption).where(
            DBCapsuleAdoption.step_seq == adoption.step_seq, DBCapsuleAdoption.returned_by.is_(None),
        ).values(returned_by=request_id))
        await self.db.execute(delete(DBRelationDismissal).where(
            DBRelationDismissal.region_id == r, or_(DBRelationDismissal.from_id == n, DBRelationDismissal.to_id == n),
        ))
        await prune_views(self.db, r, {n})
        await self._flush()

    async def in_use(self, region_id: str) -> bool:
        # 生成报告等操作在提交前的引用尚未落库。登记只记录所属区域、不存具体输入。
        result = await self.db.scalar(select(DBOperation.request_id).where(
            DBOperation.region_id == region_id, DBOperation.state == "running",
        ).limit(1))
        return result is not None

    async def referenced(self, node: Node) -> bool:
        n = node.id
        if await self.db.scalar(select(DBKnowledgeCard.id).where(DBKnowledgeCard.node_id == n).limit(1)):
            return True
        if await self.db.scalar(select(DBSemanticRelation.id).where(
            or_(DBSemanticRelation.from_id == n, DBSemanticRelation.to_id == n),
        ).limit(1)):
            return True
        if await self.db.scalar(select(DBDiagram.node_id).where(DBDiagram.node_id == n).limit(1)):
            return True
        return await referenced_by_view(self.db, node.region_id, n)

    @staticmethod
    def _referencing_questions():
        # 只有显式勾选过资料的提问才在用户消息上保留参考编号，供中断后要求重新确认。
        return select(DBMessage.node_id).where(DBMessage.role == "user", DBMessage.context_trace.is_not(None))

    async def reading(self, node_id: str) -> bool:
        active = self._referencing_questions().join(DBGeneration, (
            (DBMessage.node_id == DBGeneration.node_id) & (DBMessage.request_id == DBGeneration.request_id)
        )).where(DBMessage.node_id == node_id)
        return (await self.db.scalar(active)) is not None

    async def with_references(self, ids: list[str]) -> set[str]:
        found = self._referencing_questions().where(DBMessage.node_id.in_(ids)).distinct()
        return set(await self.db.scalars(found)) if ids else set()
