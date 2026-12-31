"""灵感是临时投影，不写灵感胶囊队列。动作与实际消息只在同节点、同收纳批次内关联。"""
import json
import logging
from dataclasses import replace

from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.sqlite import insert

from domain.datetime_utils import naive_utc, utc_now
from domain.insight_port import Reading, Trace
from domain.insights import STRATEGY, WINDOW, Assessment, relevant_edit
from domain.node import Node
from infra.db import DBMessage, DBStep
from infra.inspiration_schema import DBInsightPolicy as Policy, DBInsightTrace as Log
from infra.repositories.insight_read import InsightRead

logger = logging.getLogger(__name__)


def numbers(value: str) -> tuple[int, ...]:
    if not value or len(value) > 400:
        return ()
    return tuple(int(n) for n in value.split(",") if n.isascii() and n.isdigit() and len(n) < 21)


def _trace(row: Log) -> Trace:
    status = ("completed" if row.answer_id and row.completed_seq else "asked" if row.asked_id else
              "filled" if row.filled_at else "opened" if row.opened_at else "shown" if row.shown_at else "")
    return Trace(row.token, row.scope, numbers(row.refs), row.kind, row.hidden, row.through, status,
                 row.answer_id, row.completed_seq, bool(row.edited))


def _current(node: Node):
    return (Log.region_id == node.region_id, Log.node_id == node.id, Log.adoption == (node.adoption_version or 0),
            Log.strategy == STRATEGY)


def _allowed(item: Assessment, history: list[Trace]) -> bool:
    if not item.title or not item.prompt or item.at + WINDOW <= naive_utc(utc_now()):
        return False
    for action in history:
        # 用户否定的是判断本身。未处理前不允许靠新措辞再次出现。
        if action.hidden == "reject" and action.kind == item.state:
            return False
        if action.kind == item.state and (action.hidden or action.status in ("asked", "completed")):
            if sum(f.seq > action.through and f.kind == "practice.answered" for f in item.support) < 2:
                return False
    return True


class InspirationRepository(InsightRead):
    def __init__(self, db, prompt_for=None):
        super().__init__(db)
        self.prompt_for = prompt_for

    async def configure(self, region_id: str, observe: bool | None, enabled: bool | None) -> None:
        fields = {k: v for k, v in (("observe", observe), ("enabled", enabled)) if v is not None}
        if fields:
            await self.db.execute(insert(Policy).values(region_id=region_id, **fields).on_conflict_do_update(
                index_elements=["region_id"], set_=fields))

    async def snapshot(self, node: Node, *, through: int | None = None) -> Reading:
        region, key = node.region_id, node.id
        row = (await self.db.execute(select(Policy.observe, Policy.enabled).where(Policy.region_id == region))).first()
        observe, enabled = row if row else (True, True)
        if through is None:
            through = await self.db.scalar(select(func.max(DBStep.seq)).where(
                DBStep.region_id == region, DBStep.node_id == key)) or 0
        if not observe or not through:
            return Reading(observe, enabled, through, [], {}, {}, None)
        items, facts = await self.read(region, key, node.adoption_version or 0, through)
        traces = {}
        candidate = None
        if items:
            # 普通展示、重复打开都不能把拒绝、忽略或已完成的追问挤出窗口。
            filters = (*_current(node), Log.scope.in_([i.scope for i in items]), Log.through <= through)
            keys = (select(func.max(Log.through)).where(*filters, or_(Log.hidden.is_not(None), Log.asked_id.is_not(None)))
                    .group_by(Log.scope, Log.kind, Log.hidden, Log.answer_id.is_not(None)))
            query = (select(Log).where(*filters, or_(Log.through.in_(keys), Log.token.in_([i.token for i in items])))
                     .order_by(Log.through.desc()).execution_options(populate_existing=True))
            for entry in await self.db.scalars(query):
                action = _trace(entry)
                traces.setdefault(action.scope, []).append(action)
            first = items[0]
            if (enabled and not node.locked_by and first.latest == max(facts)
                    and _allowed(first, traces.get(first.scope, [])) and not await self.queued(key, first)):
                candidate = first
        return Reading(observe, enabled, through, items, facts, traces, candidate)

    async def _row(self, node: Node, reading: Reading, item: Assessment):
        await self.db.execute(insert(Log).values(
            token=item.token, region_id=node.region_id, node_id=node.id, adoption=node.adoption_version or 0,
            message_id=item.source, scope=item.scope, strategy=STRATEGY, through=reading.through,
            refs="," + ",".join(map(str, item.refs)) + ",", kind=item.state,
        ).on_conflict_do_nothing())
        return await self.db.scalar(select(Log).where(*_current(node), Log.token == item.token)
                                    .execution_options(populate_existing=True))

    async def note(self, node: Node, reading: Reading, item: Assessment, action: str) -> None:
        now = naive_utc(utc_now())
        if action == "restore":
            await self.db.execute(update(Log).where(*_current(node), Log.scope == item.scope, Log.kind == item.state,
                                                    Log.hidden == "reject").values(hidden="dismiss"))
            return
        row = await self._row(node, reading, item)
        if not row:
            return
        available = not row.hidden and not row.asked_id
        if action == "reject" or (action == "dismiss" and available):
            row.hidden = action
        elif available:
            if action in ("shown", "open", "fill"):
                row.shown_at = row.shown_at or now
            if action in ("open", "fill"):
                row.opened_at = row.opened_at or now
            if action == "fill":
                row.filled_at = row.filled_at or now
        await self._flush()

    async def link(self, node: Node, token: str, question, through: int) -> None:
        """关联失败时普通提问照常发送。不得把 token 或证据拼进模型上下文。"""
        try:
            async with self.db.begin_nested():
                reading = await self.snapshot(node, through=through)
                item = reading.candidate
                if item and item.token == token and self.prompt_for:
                    if prompt := self.prompt_for(node.id, token):
                        item = replace(item, prompt=prompt)
                if not item or item.token != token or not relevant_edit(item, question.content):
                    return
                row = await self._row(node, reading, item)
                if row and not row.hidden and not row.asked_id:
                    row.asked_id = question.id
                    row.edited = question.content.strip() != item.prompt.strip()
                    await self._flush()
        except Exception:
            logger.warning("本次未记录灵感来源，保留普通对话。")

    async def complete(self, node: Node, question_id: str, answer_id: str) -> None:
        # 含断线重试，按原提问编号只结算一次。没有完成步骤不登记。
        try:
            async with self.db.begin_nested():
                row = await self.db.scalar(select(Log).where(*_current(node), Log.asked_id == question_id,
                                                              Log.answer_id.is_(None)))
                if not row:
                    return
                # 同一节点中断、重发、提交是不同的记录。只认同一对真实问答的完成步骤。
                step = (await self.db.execute(select(DBStep.seq, DBStep.data).where(
                    DBStep.region_id == node.region_id, DBStep.node_id == node.id, DBStep.kind == "ask",
                    DBStep.seq > row.through, DBStep.inferred.is_(False)).order_by(DBStep.seq.desc()).limit(1))).first()
                if not step:
                    return
                data = json.loads(step.data)
                if (not isinstance(data, dict) or data.get("status") != "completed"
                        or data.get("question") != question_id or data.get("answer") != answer_id):
                    return
                messages = dict((await self.db.execute(select(DBMessage.role, DBMessage.id).where(
                    DBMessage.node_id == node.id, DBMessage.id.in_([question_id, answer_id]),
                    DBMessage.status == "completed", DBMessage.content != ""))).all())
                if messages != {"user": question_id, "assistant": answer_id}:
                    return
                row.completed_seq = step.seq
                row.completed_at = naive_utc(utc_now())
                row.answer_id = answer_id
                await self._flush()
        except Exception:
            logger.warning("灵感来源核对未完成，对话保留。")
