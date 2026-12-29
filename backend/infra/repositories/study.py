"""沿用 region_steps 的单一提交顺序。活动正文拆开，以便按需读和彻底撤回。"""
import json

from sqlalchemy import func, select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import aliased

from domain.capsule import CAPSULES
from domain.datetime_utils import naive_utc, utc_now
from domain.evidence import content_revision
from domain.ports import RepositoryIntegrityError
from domain.study import StudyFact, StudyPolicy, caption
from infra.db import DBCapsuleAdoption, DBMessage, DBNode, DBStep
from infra.repositories.base import SQLiteRepository
from infra.schema import DBStudy as Row, DBStudyPolicy


def _unpack(row, at) -> StudyFact | None:
    if row.schema_version != 1 or len(row.evidence) > 65536:
        return None
    try:
        data = json.loads(row.evidence)
    except (RecursionError, ValueError, TypeError):
        return None
    if not isinstance(data, dict):
        return None
    return StudyFact(row.seq, at, row.region_id, row.node_id, row.message_id, row.source_revision, row.kind,
                     row.subject_id, row.version, row.operation_id, row.actor, data)


def _scope(region_id: str):
    # 见过一次的原始资料不能因为同个胶囊后来回到这个区域而重现。
    return (select(Row, DBStep.created_at).join(DBStep, DBStep.seq == Row.seq)
            .join(DBNode, DBNode.id == Row.node_id).join(DBMessage, DBMessage.id == Row.message_id)
            .outerjoin(DBCapsuleAdoption, (DBCapsuleAdoption.node_id == Row.node_id)
                       & (DBCapsuleAdoption.region_id == Row.region_id) & DBCapsuleAdoption.returned_by.is_(None))
            .where(Row.region_id == region_id, DBStep.region_id == region_id, DBNode.region_id == region_id,
                   DBMessage.node_id == Row.node_id, DBMessage.status == "completed", DBMessage.role == "assistant",
                   Row.adoption == func.coalesce(DBCapsuleAdoption.step_seq, 0)))


def practice_disputed(region_id: str, before: int | None = None):
    """题目存疑与否按区域、节点、题组和题号核对，历史回放只看截止之前。"""
    bad = aliased(Row)
    disputed = select(bad.seq).where(
        bad.region_id == region_id, bad.node_id == Row.node_id, bad.kind == "practice.disputed",
        bad.subject_id == Row.subject_id, bad.question_id == Row.question_id,
    )
    if before is not None:
        disputed = disputed.where(bad.seq < before)
    return disputed.exists()


class StudyRepository(SQLiteRepository):
    async def watermark(self, region_id: str) -> int:
        if not region_id or region_id == CAPSULES:
            return 0
        return await self.db.scalar(select(func.max(DBStep.seq)).where(DBStep.region_id == region_id)) or 0

    async def record(
        self, *, region_id: str, node_id: str, message_id: str, source_revision: str, kind: str,
        subject_id: str, version: int, operation_id: str, evidence: dict, actor: str = "user",
    ) -> int:
        if region_id == CAPSULES:
            return 0
        if not subject_id or not operation_id or actor not in ("user", "model", "system") or not kind:
            raise ValueError("学习记录缺少动作标识")
        data = json.dumps(evidence, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        if len(data.encode()) > 65536:
            raise ValueError("单次学习材料过大")
        # 业务写入已取得节点或版本锁。只读这一条来源，不调用全区历史缺口扫描。
        source = (await self.db.execute(
            select(DBMessage.content, DBCapsuleAdoption.step_seq).join(DBNode, DBNode.id == DBMessage.node_id)
            .outerjoin(DBCapsuleAdoption, (DBCapsuleAdoption.node_id == DBNode.id)
                       & (DBCapsuleAdoption.region_id == region_id) & DBCapsuleAdoption.returned_by.is_(None))
            .where(DBNode.id == node_id, DBNode.region_id == region_id, DBMessage.id == message_id,
                   DBMessage.role == "assistant", DBMessage.status == "completed")
        )).one_or_none()
        if not source or content_revision(source[0]) != source_revision:
            raise RepositoryIntegrityError("学习材料已变化，请重新打开。")
        existing = await self.db.scalar(select(Row).where(
            Row.region_id == region_id, Row.node_id == node_id, Row.kind == kind,
            Row.subject_id == subject_id, Row.operation_id == operation_id))
        if existing:
            if existing.message_id != message_id or existing.version != version or json.loads(existing.evidence) != evidence:
                raise RepositoryIntegrityError("同一动作编号对应不同学习材料。")
            return existing.seq
        step = DBStep(region_id=region_id, node_id=node_id, kind="study", inferred=False,
                      data=json.dumps({"activity": kind, "schemaVersion": 1}), created_at=naive_utc(utc_now()))
        self.db.add(step)
        await self._flush()
        question_id = evidence.get("questionId")
        self.db.add(Row(seq=step.seq, region_id=region_id, node_id=node_id, message_id=message_id,
                        source_revision=source_revision, adoption=source[1] or 0, kind=kind, actor=actor,
                        subject_id=subject_id, version=version, operation_id=operation_id,
                        question_id=str(question_id) if question_id is not None else None,
                        schema_version=1, evidence=data, label=caption(kind, evidence),
                        hint=str(evidence.get("prompt") or evidence.get("title") or evidence.get("concept") or "")[:112]))
        await self._flush()
        return step.seq

    async def recent(
        self, region_id: str, *, node_id: str | None = None, limit: int = 500, before: int | None = None,
        after: int = 0, kinds: tuple[str, ...] = (), subject_id: str | None = None,
    ) -> list[StudyFact]:
        query = _scope(region_id).where(Row.seq > after)
        if node_id is not None:
            query = query.where(Row.node_id == node_id)
        if before is not None:
            query = query.where(Row.seq < before)
        if subject_id:
            query = query.where(Row.subject_id == subject_id)
        if kinds:
            query = query.where(Row.kind.in_(kinds))
        query = query.where(Row.kind.notin_(("practice.answered", "practice.hint", "practice.revealed"))
                            | ~practice_disputed(region_id, before))
        rows = await self.db.execute(query.order_by(Row.seq.desc()).limit(max(0, min(limit, 5000))))
        return [item for row, at in rows if (item := _unpack(row, at))]

    async def by_seq(self, region_id: str, seq: int, *, for_chat: bool = False) -> StudyFact | None:
        query = _scope(region_id).add_columns(DBMessage.content).where(Row.seq == seq)
        if for_chat:
            query = query.where(Row.kind.notin_(("practice.answered", "practice.hint", "practice.revealed"))
                                | ~practice_disputed(region_id))
        match = (await self.db.execute(query)).one_or_none()
        if not match:
            return None
        row, at, source = match
        fact = _unpack(row, at)
        return fact if fact and source and content_revision(source) == fact.source_revision else None

    async def chat_sources(self, region_id: str, node_id: str, seqs: set[int]) -> dict[int, StudyFact]:
        """按回执批量复核，不按当前时间补取答题现场。原文版本由调用方用同一批可见消息核对。"""
        ids = sorted(seqs)
        result = {}
        for start in range(0, len(ids), 500):
            rows = await self.db.execute(_scope(region_id).where(
                Row.node_id == node_id, Row.seq.in_(ids[start:start + 500]),
                Row.kind.in_(("practice.answered", "practice.hint", "practice.revealed", "figure.experiment")),
                (Row.kind == "figure.experiment") | ~practice_disputed(region_id)))
            for row, at in rows:
                fact = _unpack(row, at)
                if fact and fact.actor == "user":
                    result[fact.seq] = fact
        return result

    async def boundary(self, region_id: str, node_id: str, question_id: str) -> int | None:
        if region_id == CAPSULES:
            return 0
        seq = await self.db.scalar(select(func.min(DBStep.seq)).where(
            DBStep.region_id == region_id, DBStep.node_id == node_id, DBStep.kind == "sent",
            DBStep.data == json.dumps({"question": question_id})))
        return seq - 1 if seq else None

    async def begin(self, region_id: str, node_id: str, question_id: str) -> int:
        original = await self.boundary(region_id, node_id, question_id)
        if original is not None:
            return original
        row = DBStep(region_id=region_id, node_id=node_id, kind="sent", inferred=False,
                     data=json.dumps({"question": question_id}), created_at=naive_utc(utc_now()))
        self.db.add(row)
        await self._flush()
        return row.seq - 1

    async def policy(self, region_id: str, receiver: str, node_id: str | None = None) -> StudyPolicy:
        version = await self.db.scalar(select(DBStudyPolicy.chat_version).where(DBStudyPolicy.region_id == region_id))
        exists = False
        if node_id:
            exists = bool(await self.db.scalar(select(Row.seq).where(
                Row.region_id == region_id, Row.node_id == node_id,
                Row.kind.in_(("practice.answered", "figure.experiment", "practice.hint", "practice.revealed"))).limit(1)))
        return StudyPolicy(region_id, bool(receiver and version == receiver), has_study=exists)

    async def preferences(self, region_id: str, receiver: str, chat: bool | None) -> None:
        if chat is None:
            return
        changes = {"chat_version": receiver if chat else None}
        await self.db.execute(insert(DBStudyPolicy).values(region_id=region_id, **changes)
                              .on_conflict_do_update(index_elements=["region_id"], set_=changes))
