"""发出去之前先看一眼：这一问会带上什么、约占多少、放不放得下。只看不写，不调模型。"""

from dataclasses import dataclass, field, replace
from typing import Literal

from domain.context_window import covering_summary
from domain.context_policy import Restrictions
from domain.node_basis import BasisStore
from services.context_native import LocalPlan
from services.node_preview import node_preview
from domain.study import StudyChoice
from domain.figures import Instruction
from services import prompts
from services.context_manager import MIN_BLOCK_TOKENS, ContextManager, ContextPlan
from services.errors import NotFoundError
from services.visibility import require_node

# question 这个问题；opening 融合摘要；own 本节点原文；source 来源路径原文；
# summary 较早内容的摘要；left_out 放不下、也没有摘要的
PartKind = Literal["question", "opening", "own", "source", "summary", "left_out", "figure", "study"]
# 还没写的摘要只能猜它多长。提示词里要求不超过 300 字
UNWRITTEN = 300


@dataclass(frozen=True)
class ContextPart:
    kind: PartKind
    tokens: int
    # 消息条数
    count: int = 1
    node_id: str | None = None
    title: str = ""
    # 看得到来处的哪条回答为止，和它是第几条
    through: str | None = None
    seq: int | None = None
    # 摘要已经写好了。没写好的，发送时要多调用一次模型
    ready: bool = True
    study_seqs: tuple[int, ...] = ()
    study_details: tuple[str, ...] = ()


@dataclass(frozen=True)
class ContextEstimate:
    used: int
    limit: int
    parts: list[ContextPart] = field(default_factory=list)
    # 必须带的都放不下，还差多少
    missing: int = 0
    audit: dict | None = None
    preview: dict | None = None


class ContextEstimator:
    def __init__(self, contexts: ContextManager, basis: BasisStore | None = None):
        self.contexts = contexts
        self.basis = basis

    async def estimate(
        self, node_id: str, question: str,
        request_id: str | None = None, instruction: Instruction | None = None,
        study: StudyChoice | None = None,
        restrictions: Restrictions = Restrictions(),
        *, include_preview: bool = False,
    ) -> ContextEstimate:
        text = question.strip()
        cost = self.contexts.cost_text
        parts = [ContextPart("question", cost("user", text))] if text else []
        if instruction:
            opening = await self.contexts.opening_cost(node_id)
            instruction = self.contexts.afford(instruction, text, opening)
            if instruction:
                parts.append(ContextPart("figure", self.contexts.instruction_cost(instruction), title=instruction.title))
        await require_node(self.contexts.node_repo, node_id)
        before = None
        if request_id:
            original = await self.contexts.message_repo.get_by_request(node_id, request_id, "user")
            if not original or original[0].content != text:
                raise NotFoundError("找不到这一次提问")
            before = original[0].seq
            restrictions, study = restrictions.retry(original[0].context, study)
            if study and self.contexts.study:
                node = await self.contexts.node_repo.get_by_id(node_id)
                if node:
                    end = await self.contexts.study.store.boundary(node.region_id, node_id, original[0].id)
                    study = replace(study, cutoff=end)
        plan = await self.contexts.plan(node_id, text or None, before, instruction, study, restrictions)
        if plan.output_tokens:
            parts[0] = replace(parts[0], tokens=parts[0].tokens + plan.output_tokens)
        parts += [
            ContextPart("opening", cost("system", plan.openings[node.id][0]), node_id=node.id, title=node.title)
            for node, _ in plan.segments if node.id in plan.openings
        ]
        if not plan.missing:
            parts += await self._carried(plan)
        preview = None
        if include_preview and isinstance(plan, LocalPlan):
            # 重试只还原历史计划，不附上当前的整理笔记或后续作答。
            notes = None if request_id or restrictions.saved(study) else self.basis
            preview = await node_preview(self.contexts, plan, notes)
        return ContextEstimate(sum(part.tokens for part in parts), self.contexts.config.max_context_tokens,
                               parts, plan.missing, getattr(plan, "audit", None), preview)

    async def _carried(self, plan: ContextPlan) -> list[ContextPart]:
        raw: list[ContextPart] = []
        for (node, visible), kept in reversed(list(zip(plan.segments, plan.recent))):
            if kept:
                own = node is plan.segments[-1][0]
                raw.append(ContextPart(
                    "own" if own else "source", sum(self.contexts.cost(message) for message in kept), len(kept), node.id, node.title,
                    None if own else kept[-1].id, None if own else kept[-1].seq,
                ))
        if plan.study.text:
            raw.append(ContextPart("study", self.contexts.cost_text("system", plan.study.text), len(plan.study.seqs),
                                   study_seqs=plan.study.seqs, study_details=plan.study.details))
        if isinstance(plan, LocalPlan):
            for index, (node, _) in enumerate(plan.segments):
                if note := plan.notes[index]:
                    raw.append(ContextPart("summary", self.contexts.cost_text("system", note), plan.quoted[index], node.id, node.title))
                if plan.left[index]:
                    raw.append(ContextPart("left_out", 0, plan.left[index], node.id, node.title))
            return raw
        # 写摘要时从近到远分预算，这里照着算一遍；列出来时按来处在前
        folded: list[ContextPart] = []
        budget = plan.spare
        for (node, visible), kept in reversed(list(zip(plan.segments, plan.recent))):
            omitted = len(visible) - len(kept)
            if not omitted:
                continue
            if budget < MIN_BLOCK_TOKENS:
                folded.append(ContextPart("left_out", 0, omitted, node.id, node.title))
                continue
            saved = await self.contexts.summaries.repo.list_by_node(node.id)
            ready = covering_summary(saved, visible[omitted - 1].seq, visible[-1].seq)
            if ready:
                full = prompts.summary_block(node.title, ready.content)
                text = self.contexts.fit(full, budget)
                tokens = self.contexts.cost_text("system", text) if text else 0
            else:
                full = text = ""
                tokens = min(budget, UNWRITTEN)
            folded.append(ContextPart("summary", tokens, omitted, node.id, node.title, ready=ready is not None))
            if text != full:
                folded.append(ContextPart("left_out", 0, omitted, node.id, node.title))
            budget -= tokens
        return raw + [part for kind in ("summary", "left_out") for part in reversed(folded) if part.kind == kind]
