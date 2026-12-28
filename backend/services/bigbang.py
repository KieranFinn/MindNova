"""Big Bang 的两个独立入口。查找本地机会永远不调用模型，只有用户选中的对照可生成一次。"""
import uuid
from dataclasses import dataclass, replace
from typing import Callable

from anyio import to_thread

from domain.analysis import BigBangReport
from domain.bigbang import POLICY, Opportunity, choose
from domain.bigbang_material import excerpt, packed
from domain.capsule import CAPSULES
from domain.datetime_utils import naive_utc, utc_now
from domain.evidence import content_revision
from domain.message import Message
from domain.node import Node
from domain.operation import fingerprint_of
from domain.ports import History, LLMClient, MessageRepository, NodeRepository, ReportRepository, UnitOfWork
from domain.report_content import InvalidReport, clean_insight
from domain.study import StudyStore
from services import prompts
from services.ask_json import ask_json
from services.errors import AnalysisValidationError, ConflictError, NotFoundError
from services.operations import Settle, unregistered
from services.tokens import CharTokenEstimator

_KINDS = ("practice.answered", "figure.experiment")
_ACTIVE: set[str] = set()
_CHANGED = ("对照材料已变化，请查看最新的依据。本次没有发送。", "report_scope_changed")
_GONE = ("生成期间对照依据已移走、改写或失效。这次调用没有保存成果，也不会自动重试。", "report_sources_changed")


@dataclass(frozen=True)
class SourceRef:
    message_id: str
    node_id: str
    node_title: str
    seq: int
    role: str


@dataclass(frozen=True)
class ReportView:
    report: BigBangReport
    sources: list[SourceRef]
    new_rounds: int


@dataclass(frozen=True)
class Plan:
    region: str
    nodes: dict[str, Node]
    proposal: Opportunity
    payload: dict
    aliases: dict[str, str]
    through: int
    last: str | None
    fits: bool

    def lineage(self, nodes: dict[str, Node]) -> dict:
        """复核分叉截止和可见来源。父链改变时，即便当前节点深度恰好未变也要重新确认。"""
        pending = [s.node for s in (*self.proposal.context, *self.proposal.pair)]
        path = {}
        while pending:
            key = pending.pop()
            if key in path or key not in nodes:
                continue
            node = nodes[key]
            path[key] = (node.parent_id, node.adoption_version, node.locked_by, node.placement, node.depth,
                         [(link.source_id, link.kind, link.through) for link in node.sources])
            pending.extend(link.source_id for link in node.sources if link.through)
            if node.parent_id:
                pending.append(node.parent_id)
        return path

    @property
    def token(self) -> str:
        return fingerprint_of({
            "policy": POLICY, "region": self.region, "payload": self.payload, "aliases": self.aliases,
            "key": self.proposal.key, "facts": self.proposal.checks, "history": self.last,
            "origin": self.lineage(self.nodes),
        })

    def preview(self) -> dict:
        return {
            "key": self.proposal.key, "token": self.token, "reason": self.proposal.reason,
            "data": self.payload, "evidence": self.proposal.anchors, "fits": self.fits,
            "hasStudy": bool(self.proposal.checks),
        }


class BigBang:
    def __init__(
        self, nodes: NodeRepository, messages: MessageRepository, reports: ReportRepository,
        study: StudyStore | None, history: History, unit: UnitOfWork, llm: LLMClient, budget: int,
    ):
        self.nodes, self.messages, self.reports, self.study = nodes, messages, reports, study
        self.history, self.unit, self.llm, self.budget = history, unit, llm, budget

    async def _nodes(self, region: str) -> dict[str, Node]:
        nodes = {} if region == CAPSULES else {node.id: node for node in await self.nodes.get_by_region(region) if not node.virtual}
        if not nodes:
            raise NotFoundError("找不到这个研究区域。")
        return nodes

    async def _plan(self, region: str, through: int, history: list[BigBangReport]) -> Plan | None:
        nodes = await self._nodes(region)
        events = await self.study.recent(region, limit=360, kinds=_KINDS) if self.study else []
        events = [f for f in events if f.node_id in nodes and f.seq <= through]
        anchors = list(dict.fromkeys(f.message_id for f in events))
        messages, steps = await self.reports.report_sample(region, anchors)
        if len(messages) < 4 and len(events) < 2:
            return None
        snippets, links = await self.reports.report_exclusions(region)
        for n in nodes.values():
            if n.abstraction_reason:
                snippets.append(n.abstraction_reason)
            links.update(frozenset((n.id, link.source_id)) for link in n.sources if link.kind in ("related", "merge"))
        proposal = await to_thread.run_sync(choose, list(nodes.values()), messages, events, steps, history, snippets, links)
        if not proposal:
            return None
        estimate = CharTokenEstimator().estimate
        available = self.budget - estimate(prompts.BIGBANG_SYSTEM) - 6
        payload, aliases = proposal.packet(nodes)
        while proposal.context and estimate(packed(payload)) > available:
            proposal = replace(proposal, context=proposal.context[1:])
            payload, aliases = proposal.packet(nodes)
        # 降低预算时保证两侧均有原文，不能只截掉不利于结论的一侧。
        if estimate(packed(payload)) > available:
            for row in payload["先后两侧"]:
                for label, limit in (("问题", 180), ("回答节选", 260)):
                    row[label] = excerpt(row[label], limit)
        return Plan(region, nodes, proposal, payload, aliases, through, history[-1].id if history else None,
                    estimate(packed(payload)) <= available)

    async def inspect(self, region: str, previous: str | None = None) -> dict:
        if region == CAPSULES:
            raise NotFoundError("灵感胶囊没有区域洞见。")
        through = await self.study.watermark(region) if self.study else 0
        stamp = fingerprint_of({"policy": POLICY, "region": region, "through": through, "budget": self.budget})
        if previous == stamp and through:
            return {"stamp": stamp, "unchanged": True}
        reports = await self.reports.list_by_region(region)
        directory = [{"id": item.id, "createdAt": naive_utc(item.created_at).isoformat() + "Z",
                      "hidden": bool(item.content.get("unavailable"))} for item in reversed(reports)]
        plan = await self._plan(region, through, reports)
        if self.study and await self.study.watermark(region) != through:
            # 资格是轻量提示。资料并发变化后不把旧对照交给界面，也不以旧截止发布候选。
            return {"changed": True}
        return {"stamp": stamp, "history": directory, "opportunity": plan.preview() if plan else None}

    async def _sources(self, plan: Plan, *, final: bool) -> dict[str, Message]:
        messages = {}
        error = _GONE if final else _CHANGED
        for s in (*plan.proposal.context, *plan.proposal.pair):
            for original in (s.turn.question, s.turn.answer):
                if original.id in messages:
                    continue
                current = await self.messages.get_by_id(original.id)
                if (not current or current.node_id != s.node or current.status != "completed"
                        or current.role != original.role or not current.content.startswith(original.content)):
                    raise ConflictError(*error)
                messages[current.id] = current
            if s.action != "chat":
                if not self.study:
                    raise ConflictError(*error)
                # recent 排除存疑题。by_seq 还会核对原回答修订；两项缺一不可。
                fact = await self.study.by_seq(plan.region, s.seq)
                if (not fact or fact.message_id != s.turn.answer.id
                        or not await self.reports.report_check_live(plan.region, s.seq)):
                    raise ConflictError(*error)
        return messages

    async def _recheck(self, plan: Plan, originals: dict[str, Message]) -> bool:
        # 保存前才取写锁。后续问答不改写这次材料，移出后再移回同一区域也不能复活旧来源。
        await self.nodes.get_by_id(plan.proposal.left.node, for_update=True)
        current = {node.id: node for node in await self.nodes.get_by_region(plan.region) if not node.virtual}
        for node_id in {m.node_id for m in originals.values()}:
            before, now = plan.nodes[node_id], current.get(node_id)
            if now is None or any(getattr(before, key) != getattr(now, key) for key in (
                "title", "created_at", "parent_id", "sources", "adoption_version", "locked_by", "depth",
            )):
                raise ConflictError(*_GONE)
        if plan.lineage(plan.nodes) != plan.lineage(current):
            raise ConflictError(*_GONE)
        if await self._sources(plan, final=True) != originals:
            raise ConflictError(*_GONE)
        latest = await self.reports.latest(plan.region)
        if (latest.id if latest else None) != plan.last:
            raise ConflictError("期间已有其他 Big Bang 保存，请查看最新成果。没有自动重试。", "report_superseded")
        return current.keys() != plan.nodes.keys()

    async def generate(
        self, region: str, settle: Settle = unregistered, *, token: str | None = None,
        include_study: bool = False, model_current: Callable[[], bool] = lambda: True,
    ) -> BigBangReport:
        if region in _ACTIVE:
            raise ConflictError("这个区域的 Big Bang 正在生成，不会重复发送。", "report_busy")
        _ACTIVE.add(region)
        try:
            through = await self.study.watermark(region) if self.study else 0
            plan = await self._plan(region, through, await self.reports.list_by_region(region))
            if not plan or plan.token != token:
                raise ConflictError(*_CHANGED)
            if plan.proposal.checks and (not include_study or not token):
                raise ConflictError("请先查看这次对照涉及的学习记录。本次没有发送。", "report_study_private")
            if not plan.fits:
                raise ConflictError("模型输入预算不足以容纳对照两侧，本次没有发送。")
            originals = await self._sources(plan, final=False)
            total, answered = await self.reports.report_totals(region)
            if not model_current() or self.study and await self.study.watermark(region) != through:
                raise ConflictError(*_CHANGED)
            # 取完快照就释放数据库。整个等待模型的过程中没有未提交的业务写入。
            await self.unit.rollback()
            result = await ask_json(self.llm, prompts.BIGBANG_SYSTEM, packed(plan.payload))
            sides = [{x.turn.question.id, x.turn.answer.id} for x in plan.proposal.pair]
            try:
                content = clean_insight(result, plan.aliases, sides)
            except InvalidReport as exc:
                raise AnalysisValidationError(f"{exc}。保留原有成果，没有自动重试。") from exc
            stale = await self._recheck(plan, originals)
            if not model_current():
                raise ConflictError("模型配置在生成时已变化。未发布这次结果，也不会自动重试。", "profiles_changed")
            scope = {mid: [m.node_id, plan.nodes[m.node_id].adoption_version, content_revision(m.content)]
                     for mid, m in originals.items()}
            # 仅保存来源、顺序和版本。预览、题干与参数不另存一份。
            content.update({
                "scope": scope, "checks": list(plan.proposal.checks), "anchors": plan.proposal.anchors,
                "source_ids": list(dict.fromkeys([*content["source_ids"], *scope])),
                "coverage": {"policy": POLICY, "key": plan.proposal.key, "through": through,
                             "evidence": [s.signature for s in plan.proposal.pair]},
                "stats": {"nodes": len(plan.nodes), "rounds": answered,
                          "max_depth": max(n.depth for n in plan.nodes.values()), "dense": [], "sparse": [],
                          "coverage": {"total": total, "included": len(scope), "shortened": sum(
                              len(m.content) > (380 if m.role == "user" else 740) for m in originals.values()
                          )}},
            })
            report = BigBangReport(str(uuid.uuid4()), region, content, stale, utc_now())
            await self.history.record(region, "report", report=report.id)
            await self.reports.save(report)
            if not model_current():
                raise ConflictError("模型配置已变化。这次没有保存，也不会自动重试。", "profiles_changed")
            await settle(report.id)
            await self.unit.commit()
            return report
        finally:
            _ACTIVE.discard(region)
