"""胶囊身份和回撤保护。只保存步骤号与修订指纹，不复制原文。"""

from sqlalchemy import case, delete, func, or_, select, update

from domain.capsule import CAPSULES, Adoption
from domain.node import Node
from infra.db import (
    DBCapsuleAdoption, DBDiagram, DBKnowledgeCard, DBMessage, DBOperation, DBRelationDismissal,
    DBNode, DBSemanticRelation, DBStep,
)
from infra.repositories.base import SQLiteRepository
from infra.repositories.graph_views import prune_views, referenced_by_view


class AdoptionRepository(SQLiteRepository):
    async def matching(self, query: str) -> list[tuple[str, str | None]]:
        # 单条语句同时核对归属与正文。只给出每条胶囊最近一次命中的短摘，% 和 _ 按原文查找。
        needle = func.lower(query)
        at = func.instr(func.lower(DBMessage.content), needle)
        hit = (select(func.substr(DBMessage.content, func.max(1, at - 24), len(query) + 60))
               .where(DBMessage.node_id == DBNode.id, at > 0)
               .order_by(DBMessage.seq.desc()).limit(1).scalar_subquery())
        rows = await self.db.execute(select(DBNode.id, DBNode.title, hit).where(DBNode.region_id == CAPSULES))
        folded = query.casefold()
        return [(key, excerpt) for key, title, excerpt in rows if excerpt or folded in title.casefold()]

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

    async def with_references(self, ids: list[str]) -> set[str]:
        if not ids:
            return set()
        # 旧胶囊的参考标记仍要求确认。普通图示参数和上下文排除也会留痕，不能据此推断引用。
        trace = DBMessage.context_trace
        referenced = case((func.json_valid(trace) == 1, func.json_array_length(trace, "$.reference_ids") > 0),
                          else_=True)
        return set(await self.db.scalars(select(DBMessage.node_id).where(
            DBMessage.node_id.in_(ids), DBMessage.role == "user", trace.is_not(None), referenced,
        ).distinct()))
