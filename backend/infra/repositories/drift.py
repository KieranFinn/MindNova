"""在同一个 SQLite 写事务中分离两轮或原位撤销。消息与附件的主键从不重建。"""
import json
from dataclasses import asdict, replace

from sqlalchemy import delete, or_, select, update

from domain.node_basis import scope_of
from domain.node_drift import DriftConflict, STALE
from infra.db import (DBDiagram, DBFigure, DBFigureAnchor, DBKnowledgeCard, DBLayout, DBLink, DBMessage,
                      DBNode, DBNodeSummary, DBRelationEvidence, DBSemanticRelation, DBStep)
from infra.node_basis_schema import DBBasis, DBBasisPoint, DBBranchNote, DBReview
from infra.repositories.node_basis import BasisRepository
from infra.schema import DBPractice, DBPracticeCase, DBStudy

class DriftRepository:
    def __init__(self, db):
        self.db = db

    @property
    def engine(self):
        return self.db.bind

    async def reviewing(self, node_id):
        return await self.db.scalar(select(DBReview.message_id).where(DBReview.node_id == node_id).limit(1))

    async def dismiss(self, node_id, basis):
        await self.db.execute(update(DBBasis).where(DBBasis.node_id == node_id).values(data=json.dumps(asdict(basis))))

    async def receipt(self, node):
        raw = await self.db.scalar(select(DBStep.data).where(
            DBStep.region_id == node.region_id, DBStep.node_id == node.id, DBStep.kind == "root")
            .order_by(DBStep.seq.desc()).limit(1))
        return json.loads(raw) if raw else {}

    async def connected(self, node_id):
        rel = DBSemanticRelation
        return (await self.db.scalar(select(DBLink.target_id).where(DBLink.source_id == node_id).limit(1))
                or await self.db.scalar(select(rel.id).where(or_(rel.from_id == node_id, rel.to_id == node_id)).limit(1)))

    async def remove_layout(self, node_id):
        await self.db.execute(delete(DBLayout).where(DBLayout.node_id == node_id))

    async def move(self, src, dst, rows, order):
        ids = [r.id for r in rows]
        answers = [r.id for r in rows if r.role == "assistant"]
        if len(ids) != 4 or len(answers) != 2 or len(order) != 4:
            raise DriftConflict(STALE)
        if (await self.db.scalar(select(DBLink.target_id).where(DBLink.through.in_(ids)).limit(1))
                or await self.db.scalar(select(DBNode.id).where(DBNode.fork_message_id.in_(ids)).limit(1))
                or await self.db.scalar(select(DBRelationEvidence.relation_id).where(DBRelationEvidence.message_id.in_(ids)).limit(1))):
            raise DriftConflict("这两轮已被分支或知识联系引用，原对话已保留。")

        # 共享同一幅图的多轮追问不能被拆到不同节点。练习引用的另一幅图也需要核对。
        anchor = DBFigureAnchor
        figures = set(await self.db.scalars(select(anchor.figure_id).where(anchor.message_id.in_(answers))))
        cases = await self.db.execute(select(DBPracticeCase.figure_id, DBPracticeCase.message_id).where(
            DBPracticeCase.node_id == src.id))
        if (any((f in figures) != (m in answers) for f, m in cases)
                or await self.db.scalar(select(anchor.figure_id).where(anchor.figure_id.in_(figures),
                                                                 anchor.message_id.not_in(answers)).limit(1))):
            raise DriftConflict("这两轮与其他回答共用图解，暂时不能拆开。")
        for diagram in await self.db.scalars(select(DBDiagram).where(DBDiagram.node_id == src.id)):
            refs = json.loads(diagram.source_refs)
            selected = [r for r in refs if r["message_id"] in ids]
            if selected:
                if len(selected) != len(refs):
                    raise DriftConflict("这张图示同时引用了其他问答，暂时不能拆开。")
                diagram.node_id = dst.id
                diagram.source_refs = json.dumps([{**r, "node_id":dst.id} for r in refs])
        changed = await self.db.execute(update(DBFigure).where(DBFigure.id.in_(figures), DBFigure.node_id == src.id)
                                   .values(node_id=dst.id))
        if changed.rowcount != len(figures):
            raise DriftConflict(STALE)
        for table in (DBPractice, DBPracticeCase):
            await self.db.execute(update(table).where(table.node_id == src.id, table.message_id.in_(answers)).values(node_id=dst.id))
        await self.db.execute(update(DBStudy).where(DBStudy.node_id == src.id, DBStudy.region_id == src.region_id,
                         DBStudy.adoption == (src.adoption_version or 0), DBStudy.message_id.in_(answers))
                         .values(node_id=dst.id, adoption=dst.adoption_version or 0))
        await self.db.execute(update(DBKnowledgeCard).where(DBKnowledgeCard.node_id == src.id,
                         DBKnowledgeCard.source_message_id.in_(answers)).values(node_id=dst.id))
        for msg, seq in zip(rows, order, strict=True):
            moved = await self.db.execute(update(DBMessage).where(DBMessage.id == msg.id, DBMessage.node_id == src.id,
                                     DBMessage.seq == msg.seq).values(node_id=dst.id, seq=seq))
            if moved.rowcount != 1:
                raise DriftConflict(STALE)
        both = (src.id, dst.id)
        await self.db.execute(delete(DBNodeSummary).where(DBNodeSummary.node_id.in_(both)))
        await self.db.execute(delete(DBBranchNote).where(DBBranchNote.node_id == src.id, DBBranchNote.message_id.in_(answers)))
        await self.db.flush()


    async def rewind(self, node, before):
        # 仅保留分离点之前的笔记和原有分叉来源。跨过分离点的旧快照不再有权参与上下文。
        old = await BasisRepository(self.db).at(node.id, before - 1)
        if old and old.scope != scope_of(node):
            old = None
        await self.db.execute(delete(DBBasisPoint).where(DBBasisPoint.node_id == node.id, DBBasisPoint.seq >= before))
        await self.db.execute(update(DBBasis).where(DBBasis.node_id == node.id).values(
            seq=old.seq if old else 0, data=json.dumps(asdict(replace(old, drift=old.drift.clear()))) if old else None))
