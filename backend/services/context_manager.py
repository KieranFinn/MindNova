from dataclasses import dataclass

from domain.study import StudyChoice
from services.study_context import Material, POLICY, StudyContext
from domain.context_policy import Restrictions, wants_page
from domain.context_window import WindowLimits, plan_recent
from domain.knowledge_search import rank_knowledge
from domain.figure_blocks import for_context
from domain.figures import Instruction
from domain.message import ContextTrace, LLMMessage, Message, format_messages
from domain.node import Node
from domain.references import Reference
from domain.ports import KnowledgeRepository, MergeRepository, MessageRepository, NodeRepository, NodeSummaryRepository, UnitOfWork
from services import prompts
from services.errors import ConflictError, ContextBudgetExceeded, InvalidReferenceError
from services.node_summaries import MessageSummarizer, NodeSummaries
from services.tokens import CharTokenEstimator, TokenEstimator
from services.visibility import Segment, ancestry, visible_ranges, visible_segments

# 摘要和知识合起来最多占总预算的四分之一，知识自己最多占一成。
SUPPORT_SHARE = 0.25
KNOWLEDGE_SHARE = 0.10
KNOWLEDGE_LIMIT = 5
KNOWLEDGE_MIN_SCORE = 0.3
MIN_BLOCK_TOKENS = 20


@dataclass(frozen=True)
class ContextWindowConfig:
    max_context_messages: int
    max_context_tokens: int = 16000

    def __post_init__(self):
        if self.max_context_messages < 1:
            raise ValueError("max_context_messages must be at least 1")
        if self.max_context_tokens < 1:
            raise ValueError("max_context_tokens must be at least 1")


@dataclass(frozen=True)
class BuiltContext:
    messages: list[LLMMessage]
    trace: ContextTrace


@dataclass(frozen=True)
class ContextPlan:
    """这一问打算带上什么。算的时候只看不写，也不调模型。"""

    # 看得到的，来处在前，自己在最后
    segments: list[Segment]
    # 各来处带原文的那些。比看得到的少，前面的就要靠摘要
    recent: list[list[Message]]
    # 融合节点开头的摘要：节点编号 → （文字，融合编号）
    openings: dict[str, tuple[str, str]]
    knowledge: str | None
    knowledge_ids: tuple[str, ...]
    # 还剩多少可以给摘要
    spare: int
    # 问题和融合摘要是一定要带的，它们自己就放不下时，还差多少
    missing: int = 0
    # 普通聊天的可选输出格式说明。与图解追问互斥，和本次问题合并计费估算。
    output_tokens: int = 0
    study: Material = Material()
    knowledge_versions: tuple[int, ...] = ()


class ContextManager:
    """决定模型看得到什么。

    可见范围：当前节点的全部历史，加上每一层祖先截止到分叉那句回答的历史。
    兄弟分支、锚点之后的内容、其他区域，一律不可见，摘要和知识也按同一条线过滤。
    """

    def __init__(
        self,
        message_repo: MessageRepository,
        summary_repo: NodeSummaryRepository,
        summarizer: MessageSummarizer,
        unit_of_work: UnitOfWork,
        node_repo: NodeRepository,
        config: ContextWindowConfig | None = None,
        token_estimator: TokenEstimator | None = None,
        knowledge_repo: KnowledgeRepository | None = None,
        merge_repo: MergeRepository | None = None,
        study: StudyContext | None = None,
    ):
        self.message_repo = message_repo
        self.node_repo = node_repo
        self.config = config or ContextWindowConfig(max_context_messages=10)
        self.token_estimator = token_estimator or CharTokenEstimator()
        self.knowledge_repo = knowledge_repo
        self.merge_repo = merge_repo
        self.study = study
        self.summaries = NodeSummaries(summary_repo, summarizer, unit_of_work, self.cost)

    async def visible_messages(self, node_id: str) -> list[Message]:
        return [message for _, messages in await self._visible_segments(node_id) for message in messages]

    async def visible_path(self, node: Node) -> list[Node]:
        path, _ = await visible_ranges(self.node_repo, self.message_repo, node)
        return path

    def afford(
        self, instruction: Instruction | None, content: str, opening: int, reference: Reference | None,
    ) -> Instruction | None:
        """可选图示不挤占必要资料。显式选中的图示无法带上时，如实报超限，不能静默忽略。"""
        if not instruction or instruction.focus:
            return instruction
        limit = self.config.max_context_tokens
        available = limit - opening - self.reference_cost(reference) - self.cost_text("user", content.strip())
        return instruction if self.instruction_cost(instruction) <= min(limit // 3, available) else None

    def instruction_cost(self, instruction: Instruction | None) -> int:
        if not instruction:
            return 0
        extra = self.cost_text("user", instruction.readings) if instruction.readings else 0
        return self.cost_text("system", instruction.text) + extra

    def assert_fits(
        self, content: str, opening: int = 0, reference: Reference | None = None, instruction: Instruction | None = None,
    ) -> None:
        """落库之前先看本轮输入自己放不放得下，放不下就明确拒绝。opening 是一定要带的融合摘要。"""
        missing = self.cost_text("user", content) + opening + self.reference_cost(reference) - self.config.max_context_tokens
        missing += self.instruction_cost(instruction)
        if missing > 0 and instruction:
            raise ContextBudgetExceeded(f"问题和图示参数超出上限约 {missing} token，请精简问题或取消追问图示")
        if missing > 0 and reference:
            raise ContextBudgetExceeded(f"问题和参考资料超出上限约 {missing} token，请精简问题或少选几张卡")
        if missing > 0:
            raise ContextBudgetExceeded(
                f"这条消息太长，超过了 {self.config.max_context_tokens} token 的上下文上限，请拆开再发"
            )

    def reference_cost(self, reference: Reference | None) -> int:
        return self.cost_text("system", reference.text) if reference else 0

    def output_cost(self, question: str | None, instruction: Instruction | None, spare: int) -> int:
        """只使用本轮问题、必带材料和最近对话之外的余额，不因格式提示挤掉上文。"""
        if not question or instruction or not wants_page(question):
            return 0
        tokens = self.cost_text("system", prompts.CHAT_OUTPUT)
        return tokens if tokens <= spare else 0

    async def opening_cost(self, node_id: str) -> int:
        """这条路上的融合摘要要占多少。它们是对话的开头，不能悄悄丢掉。"""
        try:
            path = [item for item, _ in await ancestry(self.node_repo, node_id)]
        except InvalidReferenceError:
            return 0  # 来历不全的旧节点，到真正提问时再说明原因
        return sum(self.cost_text("system", text) for text, _ in (await self._openings(path)).values())

    async def _openings(self, path: list[Node]) -> dict[str, tuple[str, str]]:
        """路上由融合长出来的节点，开头各有一段摘要。返回节点对应的（摘要，融合编号）。"""
        born = [node.id for node in path if node.merge_id]
        if not born or self.merge_repo is None:
            return {}
        return {key: (prompts.merge_block(merge), merge.id) for key, merge in (await self.merge_repo.by_results(born)).items()}

    async def build_context(self, node_id: str, current_message_id: str | None = None) -> list[LLMMessage]:
        return (await self.build(node_id, current_message_id)).messages

    async def _budget(
        self, question: str | None, openings: dict[str, tuple[str, str]], reference: Reference | None,
        instruction_tokens: int, study: StudyChoice | None, current: Segment,
    ) -> tuple[int, Material]:
        """先扣必带内容。学习材料最多用剩余的三分之一，来源由各自的策略先筛选。"""
        limit = self.config.max_context_tokens
        available = limit - (self.cost_text("user", question) if question else 0)
        available -= sum(self.cost_text("system", text) for text, _ in openings.values())
        available -= self.reference_cost(reference) + instruction_tokens
        if available < 0 or not self.study or not study:
            return available, Material()
        material = await self.study.select(*current, question, study, self.cost_text,
                                           min(available // 3, limit // 6, 1400))
        if material.text:
            available -= self.cost_text("system", material.text)
        return available, material

    async def plan(
        self, node_id: str, question: str | None = None, before: int | None = None, reference: Reference | None = None,
        instruction: Instruction | None = None, study: StudyChoice | None = None,
        restrictions: Restrictions = Restrictions(),
    ) -> ContextPlan:
        """before 是这一问在本节点里的位置，只算它前面的；不给就是还没发出去。"""
        visible = await self._visible_segments(node_id, before)
        segments = [(n, [for_context(m) for m in messages]) for n, messages in visible]
        openings = await self._openings([node for node, _ in segments])
        available, material = await self._budget(question, openings, reference, self.instruction_cost(instruction),
                                                 study, segments[-1])
        if available < 0:
            return ContextPlan(segments, [[] for _ in segments], openings, None, (), 0, -available)

        recent = self._choose_recent([messages for _, messages in segments], available)
        spare = available - sum(self.cost(message) for messages in recent for message in messages)
        knowledge, knowledge_ids, editions = await self._knowledge_text(segments, recent, question, spare, material.familiar)
        if knowledge:
            spare -= self.cost_text("system", knowledge)
        output = self.output_cost(question, instruction, spare)
        return ContextPlan(segments, recent, openings, knowledge, knowledge_ids, spare - output,
                           output_tokens=output, study=material, knowledge_versions=editions)

    async def build(
        self, node_id: str, current_message_id: str | None = None, reference: Reference | None = None,
        instruction: Instruction | None = None, study: StudyChoice | None = None,
        restrictions: Restrictions = Restrictions(),
    ) -> BuiltContext:
        current = await self.message_repo.get_by_id(current_message_id) if current_message_id else None
        if current_message_id and (current is None or current.node_id != node_id):
            raise InvalidReferenceError("Current message is not on this node")
        plan = await self.plan(
            node_id, current.content if current else None, current.seq if current else None, reference, instruction, study, restrictions,
        )
        if plan.missing:
            raise ContextBudgetExceeded(f"问题和所需原文超过输入预算约 {plan.missing} token，请指定更短的片段或提高输入预算")
        summaries, summarized, shortened = await self._summary_texts(plan)

        context: list[LLMMessage] = []
        if instruction:
            context.append(LLMMessage(role="system", content=instruction.text))
        elif plan.output_tokens:
            context.append(LLMMessage(role="system", content=prompts.CHAT_OUTPUT))
        focus = instruction.focus if instruction else None
        for (node, _), messages, summary in zip(plan.segments, plan.recent, summaries):
            if opening := plan.openings.get(node.id):
                context.append(LLMMessage(role="system", content=opening[0]))
            if summary:
                context.append(LLMMessage(role="system", content=summary))
            context.extend(format_messages(messages))
        if plan.study.text:
            context.append(LLMMessage(role="system", content=plan.study.text))
        if plan.knowledge:
            context.append(LLMMessage(role="system", content=plan.knowledge))
        if reference:
            context.append(LLMMessage(role="system", content=reference.text))
        if instruction and instruction.readings:
            # 与当轮问题相邻，适配器合并为同一条 user。原始提问和历史消息保持原样。
            context.append(LLMMessage(role="user", content=instruction.readings))
        if current:
            context.extend(format_messages([current]))
        return BuiltContext(
            context,
            ContextTrace(
                own_messages=len(plan.recent[-1]),
                inherited_messages=sum(len(messages) for messages in plan.recent[:-1]),
                summarized_nodes=summarized,
                knowledge_ids=plan.knowledge_ids,
                knowledge_versions=plan.knowledge_versions,
                study_seqs=plan.study.seqs,
                study_cutoff=plan.study.cutoff or None,
                study_policy=POLICY if plan.study.seqs else None,
                merge_ids=tuple(merge_id for _, merge_id in plan.openings.values()),
                reference_ids=reference.ids if reference else (),
                figure_id=focus.id if focus else None,
                figure_revision=focus.revision if focus else None,
                used=self.token_estimator.estimate_messages(context),
                limit=self.config.max_context_tokens,
                shortened=shortened,
                audit=getattr(plan, "audit", None),
            ),
        )

    def cost(self, message: Message) -> int:
        return self.cost_text(message.role, message.content)

    def cost_text(self, role: str, content: str) -> int:
        return self.token_estimator.estimate_messages([{"role": role, "content": content}])  # type: ignore[list-item]

    def _choose_recent(self, histories: list[list[Message]], available: int) -> list[list[Message]]:
        limit = self.config.max_context_messages
        everything = sum(self.cost(message) for messages in histories for message in messages)
        if everything <= available and all(len(messages) <= limit for messages in histories):
            return histories
        # 有内容放不下，就给摘要和知识留出空间，不让它们被原文挤掉
        reserved = min(int(self.config.max_context_tokens * SUPPORT_SHARE), available // 2)
        return plan_recent(histories, WindowLimits(limit, available - reserved), self.cost)

    async def visible_cards(self, node_id: Node | str, repo: KnowledgeRepository, segments: list[Segment] | None = None):
        if segments:
            path = [n for n, _ in segments]
            owners = {m.id: n.id for n, messages in segments for m in messages
                      if m.status == "completed" and m.role == "assistant"}
            cards = await repo.list_visible(path)
        else:
            path, limits = await visible_ranges(self.node_repo, self.message_repo, node_id)
            cards = await repo.list_visible(path)
            places = await self.message_repo.answer_positions({card.source_message_id for card in cards})
            owners = {mid: owner for mid, (owner, seq) in places.items()
                      if owner in limits and (limits[owner] is None or seq <= limits[owner])}
        return [c for c in cards if owners.get(c.source_message_id) == c.node_id]

    async def recheck_cards(self, node_id: str, trace: ContextTrace) -> None:
        if trace.knowledge_ids and self.knowledge_repo:
            cards = {c.id: c.version for c in await self.visible_cards(node_id, self.knowledge_repo)}
            if tuple(cards.get(key) for key in trace.knowledge_ids) != trace.knowledge_versions:
                raise ConflictError("准备回答期间知识卡有变化，请重新发送。")

    async def _knowledge_text(
        self,
        segments: list[Segment],
        recent: list[list[Message]],
        question: str | None,
        budget: int,
        familiar: tuple[tuple[str, str], ...] = (),
    ) -> tuple[str | None, tuple[str, ...], tuple[int, ...]]:
        if self.knowledge_repo is None or question is None:
            return None, (), ()
        visible = {message.id for _, messages in segments for message in messages}
        in_window = {message.id for messages in recent for message in messages}
        # 来源原文已经在窗口里的卡片不再重复带入
        candidates = [
            card
            for card in await self.visible_cards(segments[-1][0].id, self.knowledge_repo, segments)
            if card.source_message_id in visible and card.source_message_id not in in_window
        ]
        matches = [
            match
            for match in rank_knowledge(candidates, question, KNOWLEDGE_LIMIT)
            if match.score >= KNOWLEDGE_MIN_SCORE
        ]
        if familiar:
            def priority(match):
                lowered = match.card.content.casefold()
                known = any(mid == match.card.source_message_id and topic in lowered and topic not in question.casefold()
                            for mid, topic in familiar)
                return match.score * (.7 if known else 1)
            matches.sort(key=priority, reverse=True)
        limit = min(budget, int(self.config.max_context_tokens * KNOWLEDGE_SHARE))
        while matches:
            text = prompts.knowledge_block([match.card.content for match in matches])
            if self.cost_text("system", text) <= limit:
                ids = tuple(match.card.id for match in matches)
                versions = tuple(match.card.version for match in matches)
                return text, ids, versions
            matches.pop()
        return None, (), ()

    async def _summary_texts(self, plan: ContextPlan) -> tuple[list[str | None], tuple[str, ...], tuple[str, ...]]:
        """各来处的摘要、带了谁的摘要、谁的较早内容没能全带上。"""
        texts: list[str | None] = [None] * len(plan.segments)
        summarized: list[str] = []
        shortened: list[str] = []
        budget = plan.spare
        # 从近到远分预算：离当前节点越近的摘要越有用
        for index in range(len(plan.segments) - 1, -1, -1):
            node, visible = plan.segments[index]
            kept = plan.recent[index]
            if len(kept) == len(visible):
                continue
            if budget < MIN_BLOCK_TOKENS:
                shortened.append(node.title)
                continue
            full = prompts.summary_block(node.title, await self.summaries.get(node, visible, kept))
            text = self.fit(full, budget)
            if text != full:
                shortened.append(node.title)
            if not text:
                continue
            texts[index] = text
            summarized.append(node.title)
            budget -= self.cost_text("system", text)
        return texts, tuple(reversed(summarized)), tuple(reversed(shortened))

    def fit(self, text: str, budget: int) -> str | None:
        """把一段文字截到预算以内，截断处用省略号标出来。"""
        if self.cost_text("system", text) <= budget:
            return text
        low, high = 0, len(text)
        while low < high:
            middle = (low + high + 1) // 2
            if self.cost_text("system", text[:middle] + "…") <= budget:
                low = middle
            else:
                high = middle - 1
        return text[:low] + "…" if low else None

    async def _visible_segments(self, node_id: str, before: int | None = None) -> list[Segment]:
        # 上界只约束当前节点。祖先仍由各自的分叉锚点决定。
        through = None if before is None else before - 1
        return await visible_segments(self.node_repo, self.message_repo, node_id, through=through)
