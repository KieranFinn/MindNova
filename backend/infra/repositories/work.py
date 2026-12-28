"""短事务领取、释放数据库后计算、凭领取代次提交。仅用于无网络、幂等的本机工作。"""
from dataclasses import dataclass

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.sqlite import insert

from domain.cards import normalize
from domain.datetime_utils import naive_utc, utc_now
from domain.evidence import content_revision
from infra.db import DBMessage, DBNode
from infra.mkl_schema import DBUnitReceipt
from infra.repositories.analysis import KnowledgeRepository
from infra.repositories.base import SQLiteRepository
from infra.repositories.structure import NodeRepository
from infra.schema import DBCardDraft, DBMaintenance as Job, DBStudyPolicy


@dataclass(frozen=True)
class Work:
    key: str
    region_id: str
    node_id: str
    message_id: str
    revision: str
    attempt: int


def _lease(task):
    return (Job.key == task.key, Job.state == "working", Job.attempts == task.attempt)


class WorkRepository(SQLiteRepository):
    async def claim(self) -> Work | None:
        item = await self.db.scalar(select(Job).where(Job.state == "pending", Job.kind == "card.local",
                Job.attempts < 3).order_by(Job.priority, Job.created_at).limit(1))
        if not item:
            return None
        task = Work(item.key, item.region_id, item.node_id, item.message_id, item.revision, item.attempts + 1)
        write = await self.db.execute(update(Job).where(Job.key == task.key, Job.state == "pending",
                      Job.attempts == task.attempt-1).values(attempts=task.attempt, state="working"))
        return task if write.rowcount else None

    async def material(self, work: Work, *, writing: bool = False):
        node = await NodeRepository(self.db).get_by_id(work.node_id, for_update=writing)
        if not node or node.region_id != work.region_id or node.locked_by or node.virtual:
            return None
        source = await self.db.scalar(select(DBMessage.content).select_from(Job)
            .join(DBStudyPolicy, DBStudyPolicy.region_id == Job.region_id)
            .join(DBMessage, DBMessage.id == Job.message_id)
            .join(DBNode, DBNode.id == DBMessage.node_id)
            .where(*_lease(work), Job.region_id == node.region_id, DBNode.id == node.id,
                   DBStudyPolicy.suggest_cards == 1, DBMessage.status == "completed", DBMessage.role == "assistant"))
        if not source or content_revision(source) != work.revision:
            return None
        cards = [c for c in await KnowledgeRepository(self.db).list_by_region(node.region_id) if c.node_id == node.id]
        return source, cards

    async def finish(self, task: Work, candidates, before) -> None:
        current = await self.material(task, writing=True)
        outcome = "stale"
        if current and before == [(c.id, c.version) for c in current[1]]:
            outcome = "unchanged"
            pending = {normalize(value) for value in await self.db.scalars(select(DBCardDraft.content).where(
                    DBCardDraft.node_id == task.node_id, DBCardDraft.state == "pending"))}
            for row in candidates:
                if len(pending) >= 50 or normalize(row.content) in pending:
                    continue
                pending.add(normalize(row.content))
                saved = await self.db.execute(insert(DBCardDraft).values(
                    **vars(row), node_id=task.node_id, region_id=task.region_id, state="pending",
                    created_at=naive_utc(utc_now())).on_conflict_do_nothing())
                if saved.rowcount:
                    outcome = "offered"
        released = await self.db.execute(delete(Job).where(*_lease(task)))
        if current and released.rowcount:
            await self.db.execute(insert(DBUnitReceipt).values(
                message_id=task.message_id,source_revision=task.revision,node_id=task.node_id,
                region_id=task.region_id,strategy=1,outcome=outcome).on_conflict_do_nothing())

    async def interrupted(self, task: Work):
        await self.db.execute(update(Job).where(*_lease(task)).values(
                             state="pending" if task.attempt < 3 else "stopped"))
