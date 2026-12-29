import logging
from dataclasses import replace

from domain.capsule import CAPSULES
from domain.datetime_utils import naive_utc, utc_now
from domain.history import Step, StepKind, StepView, merge_moves
from domain.history_gaps import RegionNow, missing_steps
from domain.message import MessageHit
from domain.ports import (
    HistoryRepository,
    KnowledgeRepository,
    LayoutRepository,
    MessageRepository,
    NodeRepository,
    RegionRepository,
    ReportRepository,
    UnitOfWork,
)
from services.errors import NotFoundError

logger = logging.getLogger(__name__)
_CREATES: set[StepKind] = {"root", "capsule", "branch", "abstract", "merge", "extend"}


class HistoryService:
    """一直开着的录制：别的服务每次改动之前来记一步，和改动一起提交。

    要么都成，要么都不成，所以不会出现改了没记、或者记了没改。
    """

    def __init__(
        self,
        history_repo: HistoryRepository,
        region_repo: RegionRepository,
        node_repo: NodeRepository,
        message_repo: MessageRepository,
        knowledge_repo: KnowledgeRepository,
        report_repo: ReportRepository,
        layout_repo: LayoutRepository,
        unit_of_work: UnitOfWork,
    ):
        self.history_repo = history_repo
        self.region_repo = region_repo
        self.node_repo = node_repo
        self.message_repo = message_repo
        self.knowledge_repo = knowledge_repo
        self.report_repo = report_repo
        self.layout_repo = layout_repo
        self.unit_of_work = unit_of_work

    async def search(self, query: str, node_id: str | None, region_id: str | None,
                     offset: int, limit: int) -> tuple[list[MessageHit], bool]:
        """只查已保存的正文。无需补录演化历史、创建索引或访问模型。"""
        if node_id is not None:
            node = await self.node_repo.get_by_id(node_id)
            if node is None or node.region_id != region_id:
                raise NotFoundError("这段对话已移动或删除")
        rows = await self.message_repo.search(query, node_id, region_id, offset, limit + 1)
        return rows[:limit], len(rows) > limit

    async def prepare(self, region_id: str) -> None:
        # 调用方已持有写锁。先前的学习事实也会占用序号，不能只看有没有记录。
        started = getattr(self.history_repo, "started", None)
        if region_id != CAPSULES and (not started or not await started(region_id)):
            await self._catch_up(region_id)

    async def record(self, region_id: str, kind: StepKind, node_id: str | None = None, **data: object) -> None:
        """在改动之前调用，由调用方提交。

        先补齐以前没记到的，再记这一步：删掉一个旧分支之后，就再也看不出它是什么时候来的了。
        """
        if kind != "start":
            now = await self._catch_up(region_id)
            known = {node.id for node in now.nodes} if now else set()
            # 生成回答期间，区域或节点可能已经被删掉
            if not now or (node_id and kind not in _CREATES and node_id not in known):
                return
        await self.history_repo.append([Step(region_id, kind, utc_now(), node_id, data)])

    async def timeline(self, region_id: str) -> list[StepView]:
        now = await self._catch_up(region_id)
        if now is None:
            raise NotFoundError("区域不存在，可能已被删除")
        steps = merge_moves(await self.history_repo.list_by_region(region_id))
        archive = getattr(self.history_repo, "original_cards", None)
        editions = await archive(region_id) if archive else {}
        await self.unit_of_work.commit()
        questions = {message.id: message.opening for message in now.messages}
        cards = {card.id: editions.get(card.id, card.content) for card in now.cards}
        reports = {report.id: str(report.content.get("overview", "")) for report in now.reports}
        # 撤回后即使后来又放回同一区域，第一次收纳那一段仍只显示结构和标题。
        returned = {step.node_id: step.seq for step in steps if step.kind == "capsule_return"}

        def texts(step: Step) -> list[str]:
            if step.seq < returned.get(step.node_id, 0):
                return []
            found = [
                questions.get(step.data.get("question", "")),
                reports.get(step.data.get("report", "")),
                *(questions.get(item["question"]) for item in step.data.get("asked", [])),
                *(cards.get(card) for card in step.data.get("cards", [])),
            ]
            return [text for text in found if text]

        def visible(step: Step) -> Step:
            if step.kind == "root" and "splitFrom" in step.data:
                # 回放按问题编号追踪原文位置，不暴露撤销凭据、内部顺序和已撤回材料。
                data = {k:step.data[k] for k in ("title", "splitFrom")}
                if step.seq >= returned.get(data["splitFrom"], 0) and step.seq >= returned.get(step.node_id, 0):
                    data["splitQuestions"] = step.data.get("splitQuestions", [])
                return replace(step, data=data)
            if step.seq >= returned.get(step.node_id, 0):
                return step
            if step.kind in ("ask", "sent"):
                return replace(step, data={"question": f"withdrawn-{step.seq}", "answer": None, "withdrawn": True,
                                           "status": step.data.get("status", "interrupted")})
            if step.kind == "study":
                return replace(step, data={"activity": "unavailable", "schemaVersion": 1})
            if step.kind != "capsule":
                return step
            # 已移走的消息编号也无需离开引擎。留一个轮数，足够画出当时的节点。
            rounds = sum(item["status"] == "completed" for item in step.data.get("asked", []))
            return replace(step, data={**step.data, "asked": [], "withdrawnRounds": rounds})

        return [StepView(visible(step), texts(step)) for step in steps]

    async def _catch_up(self, region_id: str) -> RegionNow | None:
        # 先拿到写锁再对照，两个回答同时完成时才不会各补一遍
        region = await self.region_repo.get_by_id(region_id, for_update=True)
        if region is None:
            return None
        nodes = await self.node_repo.get_by_region(region_id)
        cards = await self.knowledge_repo.list_by_region(region_id)
        reports = await self.report_repo.list_by_region(region_id)
        now = RegionNow(
            region=replace(region, created_at=naive_utc(region.created_at)),
            nodes=[replace(node, created_at=naive_utc(node.created_at)) for node in nodes],
            messages=await self.message_repo.outlines(region_id),
            cards=[replace(card, created_at=naive_utc(card.created_at)) for card in cards],
            reports=[replace(report, created_at=naive_utc(report.created_at)) for report in reports],
            positions=await self.layout_repo.list_by_region(region_id),
            views=await self.history_repo.views(region_id),
            relations=await self.history_repo.relation_outlines(region_id),
            diagrams=await self.history_repo.diagram_outlines(region_id),
        )
        structural = getattr(self.history_repo, "structural", self.history_repo.list_by_region)
        steps = await structural(region_id)
        try:
            missing = missing_steps(now, steps)
        except Exception:
            # 推算只是锦上添花；遇到读不懂的旧数据，也不能连累正要保存的回答
            logger.exception("Could not work out missing history")
            missing = []
        await self.history_repo.append(missing)
        return now
