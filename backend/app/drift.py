"""在同一个 SQLite 写事务中分离两轮或原位撤销。消息与附件的主键从不重建。"""
import json
from dataclasses import asdict, replace
from uuid import uuid4

from sqlalchemy import delete, or_, select, update

from domain.capsule import CAPSULES
from domain.context_policy import pairs
from domain.node import Node, checked_title
from domain.node_basis import Basis, Snapshot, scope_of, stamp
from domain.operation import fingerprint_of
from infra.db import (DBDiagram, DBFigure, DBFigureAnchor, DBKnowledgeCard, DBLayout, DBLink, DBMessage,
                      DBNode, DBNodeSummary, DBRelationEvidence, DBSemanticRelation, DBStep)
from infra.node_basis_schema import DBBasis, DBBasisPoint, DBBranchNote, DBReview
from infra.repositories.node_basis import BasisRepository
from infra.schema import DBPractice, DBPracticeCase, DBStudy
from services.errors import ConflictError
from services.node_service import NodeService

STALE = "这两轮或节点已经变化，请重新打开对话。"


def eligible(node):
    return (node and node.region_id != CAPSULES and not node.virtual and not node.locked_by
            and not node.merge_id and not node.has_references)


def proposal(node, basis):
    if not eligible(node) or not basis or basis.scope != scope_of(node) or not basis.drift.first:
        return None
    state = basis.drift
    if state.hidden:
        return None
    proof = fingerprint_of({"node":node.id, "scope":basis.scope, "message":basis.message,
                            "receiver":basis.receiver, "state":asdict(state)})
    return {"stage":2 if state.second else 1, "proof":proof, "direction":state.direction,
            "event":state.second or state.first, "first":state.first}


def _seal(rows):
    return fingerprint_of({"messages":[(m.id, m.seq, m.role, m.status, m.request_id, m.content) for m in rows]})


def _selected(turns, basis):
    state = basis.drift
    selected = [t for t in turns if t.key in (state.first, state.second)]
    # 自动切题后笔记的引用可能缩短。新版单独核验两轮，旧记录仍须命中原引用。
    second_refs = (state.second_ref,) if state.second_ref else basis.references
    if (len(selected) != 2 or len(turns) <= 2 or selected[0].key != state.first
            or stamp(selected[0]) != state.first_ref or stamp(selected[1]) not in second_refs):
        raise ConflictError(STALE)
    return selected


async def _check(service, node, db):
    if (not eligible(node) or await service.generation_repo.any_active([node.id])
            or await service.merge_repo.busy([node.id])
            or await db.scalar(select(DBReview.message_id).where(DBReview.node_id == node.id).limit(1))):
        raise ConflictError("节点正在处理其他任务或归属已变，暂时不能移动。")
    rows = await service.message_repo.get_by_node(node.id)
    if any(r.status == "generating" for r in rows):
        raise ConflictError("请等待回答完成。")
    return rows


async def _move(db, src, dst, rows, order):
    ids = [r.id for r in rows]
    answers = [r.id for r in rows if r.role == "assistant"]
    if len(ids) != 4 or len(answers) != 2 or len(order) != 4:
        raise ConflictError(STALE)
    if (await db.scalar(select(DBLink.target_id).where(DBLink.through.in_(ids)).limit(1))
            or await db.scalar(select(DBNode.id).where(DBNode.fork_message_id.in_(ids)).limit(1))
            or await db.scalar(select(DBRelationEvidence.relation_id).where(DBRelationEvidence.message_id.in_(ids)).limit(1))):
        raise ConflictError("这两轮已被分支或知识联系引用，原对话已保留。")

    # 共享同一幅图的多轮追问不能被拆到不同节点。练习引用的另一幅图也需要核对。
    anchor = DBFigureAnchor
    figures = set(await db.scalars(select(anchor.figure_id).where(anchor.message_id.in_(answers))))
    cases = await db.execute(select(DBPracticeCase.figure_id, DBPracticeCase.message_id).where(
        DBPracticeCase.node_id == src.id))
    if (any((f in figures) != (m in answers) for f, m in cases)
            or await db.scalar(select(anchor.figure_id).where(anchor.figure_id.in_(figures),
                                                             anchor.message_id.not_in(answers)).limit(1))):
        raise ConflictError("这两轮与其他回答共用图解，暂时不能拆开。")
    for diagram in await db.scalars(select(DBDiagram).where(DBDiagram.node_id == src.id)):
        refs = json.loads(diagram.source_refs)
        selected = [r for r in refs if r["message_id"] in ids]
        if selected:
            if len(selected) != len(refs):
                raise ConflictError("这张图示同时引用了其他问答，暂时不能拆开。")
            diagram.node_id = dst.id
            diagram.source_refs = json.dumps([{**r, "node_id":dst.id} for r in refs])
    changed = await db.execute(update(DBFigure).where(DBFigure.id.in_(figures), DBFigure.node_id == src.id)
                               .values(node_id=dst.id))
    if changed.rowcount != len(figures):
        raise ConflictError(STALE)
    for table in (DBPractice, DBPracticeCase):
        await db.execute(update(table).where(table.node_id == src.id, table.message_id.in_(answers)).values(node_id=dst.id))
    await db.execute(update(DBStudy).where(DBStudy.node_id == src.id, DBStudy.region_id == src.region_id,
                     DBStudy.adoption == (src.adoption_version or 0), DBStudy.message_id.in_(answers))
                     .values(node_id=dst.id, adoption=dst.adoption_version or 0))
    await db.execute(update(DBKnowledgeCard).where(DBKnowledgeCard.node_id == src.id,
                     DBKnowledgeCard.source_message_id.in_(answers)).values(node_id=dst.id))
    for msg, seq in zip(rows, order, strict=True):
        moved = await db.execute(update(DBMessage).where(DBMessage.id == msg.id, DBMessage.node_id == src.id,
                                 DBMessage.seq == msg.seq).values(node_id=dst.id, seq=seq))
        if moved.rowcount != 1:
            raise ConflictError(STALE)
    both = (src.id, dst.id)
    await db.execute(delete(DBNodeSummary).where(DBNodeSummary.node_id.in_(both)))
    await db.execute(delete(DBBranchNote).where(DBBranchNote.node_id == src.id, DBBranchNote.message_id.in_(answers)))
    await db.flush()


async def _rewind(db, node, before):
    # 仅保留分离点之前的笔记和原有分叉来源。跨过分离点的旧快照不再有权参与上下文。
    old = await BasisRepository(db).at(node.id, before - 1)
    if old and old.scope != scope_of(node):
        old = None
    await db.execute(delete(DBBasisPoint).where(DBBasisPoint.node_id == node.id, DBBasisPoint.seq >= before))
    await db.execute(update(DBBasis).where(DBBasis.node_id == node.id).values(
        seq=old.seq if old else 0, data=json.dumps(asdict(replace(old, drift=old.drift.clear()))) if old else None))


async def decide(service: NodeService, db, node_id, proof, action):
    node = await service.node_repo.get_by_id(node_id, for_update=True)
    store = BasisRepository(db)
    basis, _ = await store.read(node_id)
    item = proposal(node, basis)
    if not item or item["stage"] != 2 or item["proof"] != proof:
        raise ConflictError(STALE)
    rows = await _check(service, node, db)
    if not rows or rows[-1].id != basis.message:
        raise ConflictError(STALE)
    if action == "dismiss":
        hidden = replace(basis, drift=replace(basis.drift, hidden=True))
        await db.execute(update(DBBasis).where(DBBasis.node_id == node.id).values(data=json.dumps(asdict(hidden))))
        return {"nodeId":node.id}, None
    await service.require_leaves(node.id)
    selected = _selected(pairs([(node, rows)]), basis)
    moving = [m for t in selected for m in (t.question, t.answer)]
    order = [m.seq for m in moving]
    remaining = [r for r in rows if r.seq not in order]
    new = Node.create_root(str(uuid4()), node.region_id, checked_title(basis.drift.direction))
    # 回放只新增结构事件，保留原提问、学习与模型回执。撤销仅允许恢复这一笔，不能指定任意目标。
    seal = fingerprint_of({"node":new.id, "source":_seal(remaining), "scope":scope_of(node),
                           "moved":_seal([replace(m, seq=i) for i, m in enumerate(moving, 1)])})
    await service.history.record(node.region_id, "root", new.id, title=new.title, splitFrom=node.id,
                                 splitQuestions=[t.question.id for t in selected], splitSeal=seal, splitOrder=order)
    await service.node_repo.save(new)
    await service.node_repo.place(new, "independent")
    await _move(db, node, new, moving, [1, 2, 3, 4])
    await _rewind(db, node, order[0])
    # 不请求模型。只从两轮自身建立新节点的初始笔记，不继承原节点的基线或答题反馈。
    prior = None
    for turn in pairs([(new, await service.message_repo.get_by_node(new.id))]):
        prior = Snapshot(new, turn, basis.receiver, (), prior).advance({"topic":turn.question.content[:50], "match":0})
        await store.advance(new.id, prior)
    await service.node_repo.touch(new.id, new.created_at)
    await service.report_repo.mark_region_stale(node.region_id)
    return {"nodeId":new.id, "undo":seal}, basis


async def undo(service: NodeService, db, node_id, proof, basis: Basis | None):
    node = await service.node_repo.get_by_id(node_id, for_update=True)
    if not eligible(node) or node.parent_id or node.placement != "independent" or node.sources:
        raise ConflictError(STALE)
    raw = await db.scalar(select(DBStep.data).where(DBStep.region_id == node.region_id, DBStep.node_id == node.id,
                          DBStep.kind == "root").order_by(DBStep.seq.desc()).limit(1))
    receipt = json.loads(raw) if raw else {}
    if receipt.get("splitSeal") != proof or receipt.get("title") != node.title:
        raise ConflictError(STALE)
    dest = await service.node_repo.get_by_id(receipt["splitFrom"])
    if not dest or node.region_id != dest.region_id or not basis or basis.scope != scope_of(dest):
        raise ConflictError(STALE)
    await service.require_leaves(node.id, dest.id)
    remaining = await _check(service, dest, db)
    moving = await _check(service, node, db)
    rel = DBSemanticRelation
    if (fingerprint_of({"node":node.id, "source":_seal(remaining), "scope":scope_of(dest), "moved":_seal(moving)}) != proof
            or await db.scalar(select(DBLink.target_id).where(DBLink.source_id == node.id).limit(1))
            or await db.scalar(select(rel.id).where(or_(rel.from_id == node.id, rel.to_id == node.id)).limit(1))):
        raise ConflictError("分离后已有新的对话或关联，已保留两边的内容。")
    await service.history.record(node.region_id, "delete", node.id, title=node.title, nodes=[node.id], splitBack=dest.id)
    await _move(db, node, dest, moving, receipt["splitOrder"])
    # 只恢复原节点经核验的笔记和轮次。换一份凭据，分离前的延迟点击不能再次移动。
    turns = pairs([(dest, await service.message_repo.get_by_node(dest.id))])
    _selected(turns, basis)
    if turns[-1].key != basis.message or not set(basis.references).issubset(stamp(t) for t in turns):
        raise ConflictError(STALE)
    restored = replace(basis, drift=replace(basis.drift, restored=node.id, hidden=False))
    if not await BasisRepository(db).advance(dest.id, restored):
        raise ConflictError(STALE)
    await db.execute(delete(DBLayout).where(DBLayout.node_id == node.id))
    await service.node_repo.delete(node.id)
    await service.report_repo.mark_region_stale(node.region_id)
    return {"nodeId":dest.id}


class DriftActions:
    """随一次请求检查当前来源，撤销凭据只保存在本次应用进程。"""

    def __init__(self, db, service: NodeService, state):
        self.db = db
        self.service = service
        self.state = state

    def live(self, node_id, request_id):
        reviews = getattr(self.state, "node_reviews", None)
        return reviews.preview(self.db.bind, node_id, request_id) if reviews else {"waiting": True}

    async def status(self, node_id, message):
        basis, _ = await BasisRepository(self.db).read(node_id)
        if basis and basis.message == message:
            return proposal(await self.service.get_node(node_id), basis) or {}
        reviews = getattr(self.state, "node_reviews", None)
        return {"waiting": bool(reviews and (self.db.bind, node_id) in reviews.tasks)}

    async def resolve(self, node_id, proof, action):
        if not hasattr(self.state, "drift_undo"):
            self.state.drift_undo = {}
        snapshots = self.state.drift_undo
        key = (self.db.bind, node_id, proof)
        saved = None
        try:
            if action == "undo":
                result = await undo(self.service, self.db, node_id, proof, snapshots.get(key))
            else:
                result, saved = await decide(self.service, self.db, node_id, proof, action)
            await self.db.commit()
        except Exception:
            await self.db.rollback()
            raise
        if action == "undo":
            snapshots.pop(key, None)
        elif saved:
            snapshots[self.db.bind, result["nodeId"], result["undo"]] = saved
            if len(snapshots) > 32:
                snapshots.pop(next(iter(snapshots)))
        return result
