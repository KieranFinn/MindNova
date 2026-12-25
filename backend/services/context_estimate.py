"""发出去之前先看一眼：这一问会带上什么、约占多少、放不放得下。只看不写，不调模型。"""

from dataclasses import dataclass, field
from typing import Literal

from domain.context_window import covering_summary
from services import prompts
from services.context_manager import MIN_BLOCK_TOKENS, ContextManager, ContextPlan
from services.errors import NotFoundError

# question 这个问题；opening 融合摘要；own 本节点原文；source 来源路径原文；knowledge 知识卡；
# summary 较早内容的摘要；left_out 放不下、也没有摘要的
PartKind = Literal["question", "opening", "own", "source", "knowledge", "summary", "left_out"]
# 还没写的摘要只能猜它多长。提示词里要求不超过 300 字
UNWRITTEN = 300


@dataclass(frozen=True)
class ContextPart:
    kind: PartKind
    tokens: int
    # 几条消息、几张卡片
    count: int = 1
    node_id: str | None = None
    title: str = ""
    # 看得到来处的哪条回答为止，和它是第几条
    through: str | None = None
    seq: int | None = None
    # 摘要已经写好了。没写好的，发送时要多调用一次模型
    ready: bool = True


@dataclass(frozen=True)
class ContextEstimate:
    used: int
    limit: int
    parts: list[ContextPart] = field(default_factory=list)
    # 必须带的都放不下，还差多少
    missing: int = 0


class ContextEstimator:
    def __init__(self, contexts: ContextManager):
        self.contexts = contexts

    async def estimate(self, node_id: str, question: str) -> ContextEstimate:
        if await self.contexts.node_repo.get_by_id(node_id) is None:
            raise NotFoundError("节点不存在，可能已被删除")
        text = question.strip()
        plan = await self.contexts.plan(node_id, text or None)
        cost = self.contexts.cost_text
        parts = [ContextPart("question", cost("user", text))] if text else []
        parts += [
            ContextPart("opening", cost("system", plan.openings[node.id][0]), node_id=node.id, title=node.title)
            for node, _ in plan.segments if node.id in plan.openings
        ]
        if not plan.missing:
            parts += await self._carried(plan)
        return ContextEstimate(sum(part.tokens for part in parts), self.contexts.config.max_context_tokens, parts, plan.missing)

    async def _carried(self, plan: ContextPlan) -> list[ContextPart]:
        raw: list[ContextPart] = []
        for (node, visible), kept in reversed(list(zip(plan.segments, plan.recent))):
            if kept:
                own = node is plan.segments[-1][0]
                raw.append(ContextPart(
                    "own" if own else "source", sum(self.contexts.cost(message) for message in kept), len(kept), node.id, node.title,
                    None if own else visible[-1].id, None if own else visible[-1].seq,
                ))
        if plan.knowledge:
            raw.append(ContextPart("knowledge", self.contexts.cost_text("system", plan.knowledge), len(plan.knowledge_ids)))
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
