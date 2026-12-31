"""消息、摘要、生成占位。"""

import json
from datetime import datetime

from sqlalchemy import case, delete, func, or_, select, update

from domain.history import MessageOutline
from domain.capsule import CAPSULES
from domain.message import ContextTrace, Message, MessageHit
from domain.node_summary import NodeSummary
from infra.db import DBGeneration, DBIllustrationRun, DBMessage, DBNode, DBNodeSummary, DBRegion
from infra.repositories.base import SQLiteRepository
from infra.schema import DBPractice


OPENING_LENGTH = 200


def _dump_trace(trace: ContextTrace | None) -> str | None:
    if not trace:
        return None
    data = vars(trace).copy()
    for key in ("audit", "restrictions"):
        if not data[key]:
            data.pop(key)
    if not trace.study_seqs:
        for key in ("study_seqs", "study_cutoff", "study_policy"):
            data.pop(key)
    if not trace.knowledge_versions:
        data.pop("knowledge_versions")
    if not trace.reference_ids:
        data.pop("reference_ids")
    if not trace.figure_id:
        data.pop("figure_id")
        data.pop("figure_revision")
    return json.dumps(data, ensure_ascii=False)


def _load_trace(text: str | None) -> ContextTrace | None:
    if not text:
        return None
    data = json.loads(text)
    return ContextTrace(
        own_messages=data["own_messages"],
        inherited_messages=data["inherited_messages"],
        summarized_nodes=tuple(data["summarized_nodes"]),
        knowledge_ids=tuple(data["knowledge_ids"]),
        # 以前的小票没有下面几项
        merge_ids=tuple(data.get("merge_ids", ())),
        used=data.get("used"),
        limit=data.get("limit"),
        shortened=tuple(data.get("shortened", ())),
        reference_ids=tuple(data.get("reference_ids", ())),
        figure_id=data.get("figure_id"),
        figure_revision=data.get("figure_revision"),
        study_seqs=tuple(data.get("study_seqs", ())),
        study_cutoff=data.get("study_cutoff"),
        study_policy=data.get("study_policy"),
        knowledge_versions=tuple(data.get("knowledge_versions", ())),
        audit=data.get("audit"),
        restrictions=data.get("restrictions"),
    )


class MessageRepository(SQLiteRepository):
    async def search(self, query: str, node_id: str | None, region_id: str | None,
                     offset: int, limit: int) -> list[MessageHit]:
        # SQLite 在后台线程按字面查找，即使输入 %、_ 和反斜杠也不会扩大命中范围。
        # 在同一快照核对节点归属。胶囊没有区域，已删除的消息、系统提示、回放和外部资料不参与。
        m, n, r = DBMessage, DBNode, DBRegion
        at = func.instr(func.lower(m.content), func.lower(query))
        first = func.max(1, at - 32)
        statement = (
            select(n.id, m.id, r.id, r.name, n.title, m.seq, m.role,
                   func.substr(m.content, first, at - first), func.substr(m.content, at, len(query)),
                   func.substr(m.content, at + len(query), 56), at - 1, n.created_at)
            .select_from(m).join(n, n.id == m.node_id).outerjoin(r, n.region_id == r.id)
            .where(or_(n.region_id == CAPSULES, r.id.is_not(None)),
                   m.role.in_(("user", "assistant")), m.status.in_(("completed", "interrupted")), at > 0)
            .order_by(m.created_at.desc(), m.seq.desc(), m.id.desc()).offset(offset).limit(limit)
        )
        if node_id is not None:
            statement = statement.where(m.node_id == node_id, n.region_id == region_id)
        return [MessageHit(*row) for row in await self.db.execute(statement)]

    async def next_seq(self, node_id: str) -> int:
        result = await self.db.execute(select(func.max(DBMessage.seq)).where(DBMessage.node_id == node_id))
        return int(result.scalar() or 0) + 1

    async def save(self, message: Message) -> Message:
        seq = message.seq or await self.next_seq(message.node_id)
        row = DBMessage(
            id=message.id,
            node_id=message.node_id,
            seq=seq,
            role=message.role,
            content=message.content,
            status=message.status,
            request_id=message.request_id,
            context_trace=_dump_trace(message.context),
            created_at=message.created_at,
        )
        self.db.add(row)
        await self._flush()
        return self._to_domain(row)

    async def update(self, message: Message) -> None:
        await self.db.execute(
            update(DBMessage).where(DBMessage.id == message.id).values(
                content=message.content,
                status=message.status,
                request_id=message.request_id,
                context_trace=_dump_trace(message.context),
            )
        )
        await self._flush()

    async def get_by_id(self, message_id: str) -> Message | None:
        result = await self.db.execute(select(DBMessage).where(DBMessage.id == message_id))
        row = result.scalar_one_or_none()
        return self._to_domain(row) if row else None

    async def get_by_node(self, node_id: str) -> list[Message]:
        result = await self.db.execute(
            select(DBMessage).where(DBMessage.node_id == node_id).order_by(DBMessage.seq, DBMessage.id)
        )
        return [self._to_domain(row) for row in result.scalars().all()]

    async def question_of(self, answer: Message) -> str | None:
        # 先找同一节点的相邻消息，再看角色，防止越过另一条回答误配旧问题。
        row = (await self.db.execute(
            select(DBMessage.role, DBMessage.content)
            .where(DBMessage.node_id == answer.node_id, DBMessage.seq < answer.seq)
            .order_by(DBMessage.seq.desc()).limit(1)
        )).first()
        return row.content if row and row.role == "user" else None

    async def answer_positions(self, ids: set[str]) -> dict[str, tuple[str, int]]:
        """校验路径和知识来源只用编号与顺序，不读取正文和上下文小票。"""
        positions = {}
        keys = list(ids)
        for start in range(0, len(keys), 500):
            rows = await self.db.execute(select(DBMessage.id, DBMessage.node_id, DBMessage.seq).where(
                DBMessage.id.in_(keys[start:start + 500]), DBMessage.status == "completed",
                DBMessage.role == "assistant",
            ))
            positions.update((mid, (node, seq)) for mid, node, seq in rows)
        return positions

    async def completed_in(self, limits: dict[str, int | None]) -> dict[str, list[Message]]:
        """按节点和分叉界点成批取回允许使用的内容。空上界只对应当前节点。"""
        grouped: dict[str, list[Message]] = {key: [] for key in limits}
        keys = list(limits)
        for start in range(0, len(keys), 160):
            spans = []
            for key in keys[start:start + 160]:
                owner = DBMessage.node_id == key
                spans.append(owner if limits[key] is None else owner & (DBMessage.seq <= limits[key]))
            rows = await self.db.scalars(select(DBMessage)
                .where(DBMessage.status == "completed", or_(*spans)).order_by(DBMessage.node_id, DBMessage.seq))
            for row in rows:
                grouped[row.node_id].append(self._to_domain(row))
        return grouped

    async def get_by_nodes(self, node_ids: list[str]) -> list[Message]:
        if not node_ids:
            return []
        result = await self.db.execute(
            select(DBMessage)
            .where(DBMessage.node_id.in_(node_ids))
            .order_by(DBMessage.node_id, DBMessage.seq, DBMessage.id)
        )
        return [self._to_domain(row) for row in result.scalars().all()]

    async def outlines(self, region_id: str) -> list[MessageOutline]:
        opening = case((DBMessage.role == "user", func.substr(DBMessage.content, 1, OPENING_LENGTH)), else_="")
        result = await self.db.execute(
            select(DBMessage.id, DBMessage.node_id, DBMessage.role, DBMessage.status, DBMessage.created_at, opening)
            .join(DBNode, DBNode.id == DBMessage.node_id)
            .where(DBNode.region_id == region_id)
            .order_by(DBMessage.node_id, DBMessage.seq)
        )
        return [MessageOutline(*row) for row in result.all()]

    async def get_by_request(self, node_id: str, request_id: str, role: str | None = None) -> list[Message]:
        query = select(DBMessage).where(
            DBMessage.node_id == node_id,
            DBMessage.request_id == request_id,
        )
        if role:
            query = query.where(DBMessage.role == role)
        result = await self.db.execute(query.order_by(DBMessage.seq))
        return [self._to_domain(row) for row in result.scalars().all()]

    async def latest_completed_assistant(self, node_id: str) -> Message | None:
        result = await self.db.execute(
            select(DBMessage)
            .where(
                DBMessage.node_id == node_id,
                DBMessage.role == "assistant",
                DBMessage.status == "completed",
            )
            .order_by(DBMessage.seq.desc())
            .limit(1)
        )
        row = result.scalar_one_or_none()
        return self._to_domain(row) if row else None

    async def count_rounds(self, node_ids: list[str]) -> dict[str, int]:
        if not node_ids:
            return {}
        result = await self.db.execute(
            select(DBMessage.node_id, func.count())
            .where(
                DBMessage.node_id.in_(node_ids),
                DBMessage.role == "assistant",
                DBMessage.status == "completed",
            )
            .group_by(DBMessage.node_id)
        )
        return {node_id: int(count) for node_id, count in result.all()}

    async def delete(self, message_id: str) -> None:
        await self.db.execute(delete(DBIllustrationRun).where(DBIllustrationRun.message_id == message_id))
        await self.db.execute(delete(DBPractice).where(DBPractice.message_id == message_id))
        await self.db.execute(delete(DBMessage).where(DBMessage.id == message_id))
        await self._flush()

    async def delete_by_nodes(self, node_ids: list[str]) -> None:
        if node_ids:
            await self.db.execute(delete(DBIllustrationRun).where(DBIllustrationRun.node_id.in_(node_ids)))
            await self.db.execute(delete(DBPractice).where(DBPractice.node_id.in_(node_ids)))
            await self.db.execute(delete(DBMessage).where(DBMessage.node_id.in_(node_ids)))
            await self._flush()

    @staticmethod
    def _to_domain(row: DBMessage) -> Message:
        return Message(
            id=row.id,
            node_id=row.node_id,
            role=row.role,
            content=row.content,
            created_at=row.created_at,
            seq=row.seq,
            status=row.status,
            request_id=row.request_id,
            context=_load_trace(row.context_trace),
        )


class NodeSummaryRepository(SQLiteRepository):
    """同一节点可以同时留几条摘要，各自写到不同的位置。

    从不同位置分出去的分支需要不同长度的摘要；只留一条的话，几个分支会互相覆盖、反复重算。
    """

    MAX_PER_NODE = 12

    async def save(self, summary: NodeSummary) -> None:
        await self.db.execute(
            delete(DBNodeSummary).where(
                DBNodeSummary.node_id == summary.node_id,
                DBNodeSummary.through_seq == summary.through_seq,
            )
        )
        self.db.add(DBNodeSummary(**summary.__dict__))
        await self._flush()
        stale = (
            await self.db.execute(
                select(DBNodeSummary.id)
                .where(DBNodeSummary.node_id == summary.node_id)
                .order_by(DBNodeSummary.created_at.desc(), DBNodeSummary.id)
                .offset(self.MAX_PER_NODE)
            )
        ).scalars().all()
        if stale:
            await self.db.execute(delete(DBNodeSummary).where(DBNodeSummary.id.in_(stale)))
            await self._flush()

    async def list_by_node(self, node_id: str) -> list[NodeSummary]:
        result = await self.db.execute(
            select(DBNodeSummary)
            .where(DBNodeSummary.node_id == node_id)
            .order_by(DBNodeSummary.through_seq, DBNodeSummary.created_at)
        )
        return [self._to_domain(row) for row in result.scalars().all()]

    async def delete_by_nodes(self, node_ids: list[str]) -> None:
        if node_ids:
            await self.db.execute(delete(DBNodeSummary).where(DBNodeSummary.node_id.in_(node_ids)))
            await self._flush()

    @staticmethod
    def _to_domain(row: DBNodeSummary) -> NodeSummary:
        return NodeSummary(
            id=row.id,
            node_id=row.node_id,
            content=row.content,
            message_count=row.message_count,
            created_at=row.created_at,
            through_seq=row.through_seq or 0,
        )


class GenerationRepository(SQLiteRepository):
    async def acquire(self, node_id: str, request_id: str, created_at: datetime) -> None:
        self.db.add(DBGeneration(node_id=node_id, request_id=request_id, created_at=created_at))
        await self._flush()

    async def get(self, node_id: str) -> DBGeneration | None:
        result = await self.db.execute(select(DBGeneration).where(DBGeneration.node_id == node_id))
        return result.scalar_one_or_none()

    async def any_active(self, node_ids: list[str]) -> bool:
        query = select(DBGeneration.node_id).where(DBGeneration.node_id.in_(node_ids)).limit(1)
        return (await self.db.scalar(query)) is not None

    async def release(self, node_id: str) -> None:
        await self.db.execute(delete(DBGeneration).where(DBGeneration.node_id == node_id))
        await self._flush()

    async def delete_by_nodes(self, node_ids: list[str]) -> None:
        if node_ids:
            await self.db.execute(delete(DBGeneration).where(DBGeneration.node_id.in_(node_ids)))
            await self._flush()
