import logging
import uuid
from dataclasses import dataclass
from typing import Protocol

from domain.context_window import (
    WindowLimits,
    base_summary,
    covering_summary,
    digest,
    fold_boundary,
    plan_recent,
)
from domain.datetime_utils import utc_now
from domain.knowledge_search import rank_knowledge
from domain.link import visible_sources
from domain.message import ContextTrace, LLMMessage, Message, format_messages
from domain.node import Node
from domain.node_summary import NodeSummary
from domain.ports import (
    KnowledgeRepository,
    LLMClient,
    MergeRepository,
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    UnitOfWork,
)
from services import prompts
from services.errors import ContextBudgetExceeded, InvalidReferenceError

logger = logging.getLogger(__name__)

Segment = tuple[Node, list[Message]]

# 摘要和知识合起来最多占总预算的四分之一，知识自己最多占一成。
SUPPORT_SHARE = 0.25
KNOWLEDGE_SHARE = 0.10
KNOWLEDGE_LIMIT = 5
KNOWLEDGE_MIN_SCORE = 0.3
MIN_BLOCK_TOKENS = 20


class TokenEstimator(Protocol):
    def estimate(self, text: str) -> int: ...

    def estimate_messages(self, messages: list[LLMMessage]) -> int: ...


class CharTokenEstimator:
    def estimate(self, text: str) -> int:
        if not text:
            return 0
        total = 0.0
        for ch in text:
            if "\u4e00" <= ch <= "\u9fff" or "\u3040" <= ch <= "\u309f" or "\u30a0" <= ch <= "\u30ff" or "\uac00" <= ch <= "\ud7af":
                total += 1.0
            elif ch.isascii() and (ch.isalnum() or ch.isspace()):
                total += 0.25
            else:
                total += 0.5
        return max(1, int(total))

    def estimate_messages(self, messages: list[LLMMessage]) -> int:
        return sum(self.estimate(message["content"]) + 3 for message in messages)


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


class MessageSummarizer:
    def __init__(self, llm_client: LLMClient):
        self.llm_client = llm_client

    async def summarize(self, messages: list[Message], previous_summary: str | None = None) -> str:
        conversation = "\n".join(
            f"{'用户' if message.role == 'user' else 'AI'}: {message.content}"
            for message in messages
        )
        chunks: list[str] = []
        async for chunk in self.llm_client.chat_stream(
            [
                {"role": "system", "content": prompts.SUMMARY_SYSTEM},
                {"role": "user", "content": prompts.summary_user(conversation, previous_summary)},
            ]
        ):
            chunks.append(chunk)
        return "".join(chunks).strip()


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
    ):
        self.message_repo = message_repo
        self.summary_repo = summary_repo
        self.summarizer = summarizer
        self.unit_of_work = unit_of_work
        self.node_repo = node_repo
        self.config = config or ContextWindowConfig(max_context_messages=10)
        self.token_estimator = token_estimator or CharTokenEstimator()
        self.knowledge_repo = knowledge_repo
        self.merge_repo = merge_repo

    async def visible_messages(self, node_id: str) -> list[Message]:
        return [message for _, messages in await self._visible_segments(node_id) for message in messages]

    async def visible_path(self, node_id: str) -> list[Node]:
        return [node for node, _ in await self._visible_segments(node_id)]

    def assert_fits(self, content: str, opening: int = 0) -> None:
        """落库之前先看本轮输入自己放不放得下，放不下就明确拒绝。opening 是一定要带的融合摘要。"""
        if self._cost_text("user", content) + opening > self.config.max_context_tokens:
            raise ContextBudgetExceeded(
                f"这条消息太长，超过了 {self.config.max_context_tokens} token 的上下文上限，请拆开再发"
            )

    async def opening_cost(self, node_id: str) -> int:
        """这条路上的融合摘要要占多少。它们是对话的开头，不能悄悄丢掉。"""
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            return 0
        nodes = {item.id: item for item in await self.node_repo.get_by_region(node.region_id)}
        try:
            path = [item for item, _ in visible_sources(nodes, node_id)]
        except ValueError:
            return 0  # 来历不全的旧节点，到真正提问时再说明原因
        return sum(self._cost_text("system", text) for text, _ in (await self._openings(path)).values())

    async def _openings(self, path: list[Node]) -> dict[str, tuple[str, str]]:
        """路上由融合长出来的节点，开头各有一段摘要。返回节点对应的（摘要，融合编号）。"""
        born = [node.id for node in path if node.merge_id]
        if not born or self.merge_repo is None:
            return {}
        return {key: (prompts.merge_block(merge), merge.id) for key, merge in (await self.merge_repo.by_results(born)).items()}

    async def build_context(self, node_id: str, current_message_id: str | None = None) -> list[LLMMessage]:
        return (await self.build(node_id, current_message_id)).messages

    async def build(self, node_id: str, current_message_id: str | None = None) -> BuiltContext:
        segments = await self._visible_segments(node_id)
        current: Message | None = None
        if current_message_id is not None:
            node, messages = segments[-1]
            current = next((item for item in messages if item.id == current_message_id), None)
            if current is None:
                raise InvalidReferenceError("Current message is not on this node")
            segments[-1] = (node, [item for item in messages if item.seq < current.seq])

        openings = await self._openings([node for node, _ in segments])
        available = self.config.max_context_tokens - (self._cost(current) if current else 0)
        available -= sum(self._cost_text("system", text) for text, _ in openings.values())
        if available < 0:
            raise ContextBudgetExceeded("Current message exceeds the context token budget")

        histories = [messages for _, messages in segments]
        recent = self._choose_recent(histories, available)
        support = available - sum(self._cost(message) for messages in recent for message in messages)

        knowledge, knowledge_ids = await self._knowledge_text(segments, recent, current, support)
        if knowledge:
            support -= self._cost_text("system", knowledge)
        summaries, summarized = await self._summary_texts(segments, recent, support)

        context: list[LLMMessage] = []
        for index, messages in enumerate(recent):
            if opening := openings.get(segments[index][0].id):
                context.append(LLMMessage(role="system", content=opening[0]))
            if summaries[index]:
                context.append(LLMMessage(role="system", content=summaries[index]))
            context.extend(format_messages(messages))
        if knowledge:
            context.append(LLMMessage(role="system", content=knowledge))
        if current:
            context.extend(format_messages([current]))
        return BuiltContext(
            context,
            ContextTrace(
                own_messages=len(recent[-1]),
                inherited_messages=sum(len(messages) for messages in recent[:-1]),
                summarized_nodes=summarized,
                knowledge_ids=knowledge_ids,
                merge_ids=tuple(merge_id for _, merge_id in openings.values()),
            ),
        )

    def _cost(self, message: Message) -> int:
        return self._cost_text(message.role, message.content)

    def _cost_text(self, role: str, content: str) -> int:
        return self.token_estimator.estimate_messages([{"role": role, "content": content}])  # type: ignore[list-item]

    def _choose_recent(self, histories: list[list[Message]], available: int) -> list[list[Message]]:
        limit = self.config.max_context_messages
        everything = sum(self._cost(message) for messages in histories for message in messages)
        if everything <= available and all(len(messages) <= limit for messages in histories):
            return histories
        # 有内容放不下，就给摘要和知识留出空间，不让它们被原文挤掉
        reserved = min(int(self.config.max_context_tokens * SUPPORT_SHARE), available // 2)
        return plan_recent(histories, WindowLimits(limit, available - reserved), self._cost)

    async def _knowledge_text(
        self,
        segments: list[Segment],
        recent: list[list[Message]],
        current: Message | None,
        budget: int,
    ) -> tuple[str | None, tuple[str, ...]]:
        if self.knowledge_repo is None or current is None:
            return None, ()
        visible = {message.id for _, messages in segments for message in messages}
        in_window = {message.id for messages in recent for message in messages}
        # 来源原文已经在窗口里的卡片不再重复带入
        candidates = [
            card
            for card in await self.knowledge_repo.list_by_region(segments[-1][0].region_id)
            if card.source_message_id in visible and card.source_message_id not in in_window
        ]
        matches = [
            match
            for match in rank_knowledge(candidates, current.content, KNOWLEDGE_LIMIT)
            if match.score >= KNOWLEDGE_MIN_SCORE
        ]
        limit = min(budget, int(self.config.max_context_tokens * KNOWLEDGE_SHARE))
        while matches:
            text = prompts.knowledge_block([match.card.content for match in matches])
            if self._cost_text("system", text) <= limit:
                return text, tuple(match.card.id for match in matches)
            matches.pop()
        return None, ()

    async def _summary_texts(
        self, segments: list[Segment], recent: list[list[Message]], budget: int
    ) -> tuple[list[str | None], tuple[str, ...]]:
        texts: list[str | None] = [None] * len(segments)
        summarized: list[str] = []
        # 从近到远分预算：离当前节点越近的摘要越有用
        for index in range(len(segments) - 1, -1, -1):
            node, visible = segments[index]
            kept = recent[index]
            if len(kept) == len(visible) or budget < MIN_BLOCK_TOKENS:
                continue
            text = self._fit(prompts.summary_block(node.title, await self._summarize(node, visible, kept)), budget)
            if not text:
                continue
            texts[index] = text
            summarized.append(node.title)
            budget -= self._cost_text("system", text)
        return texts, tuple(reversed(summarized))

    async def _summarize(self, node: Node, visible: list[Message], kept: list[Message]) -> str:
        omitted = visible[: len(visible) - len(kept)]
        upto, anchor = omitted[-1].seq, visible[-1].seq
        saved = await self.summary_repo.list_by_node(node.id)
        ready = covering_summary(saved, upto, anchor)
        if ready:
            return ready.content

        base = base_summary(saved, upto)
        covered = base.through_seq if base else 0
        boundary = fold_boundary(visible, kept, self._cost)
        pending = [message for message in visible if covered < message.seq <= boundary]
        try:
            text = (await self.summarizer.summarize(pending, base.content if base else None)).strip()
        except Exception as error:
            # 只记类型，不记正文
            logger.warning("Summary failed for node %s: %s", node.id, type(error).__name__)
            text = ""
        if not text:
            missing = digest([message for message in omitted if message.seq > covered])
            return "\n".join(part for part in (base.content if base else "", missing) if part)

        await self.summary_repo.save(
            NodeSummary(
                id=str(uuid.uuid4()),
                node_id=node.id,
                content=text,
                message_count=sum(message.seq <= boundary for message in visible),
                through_seq=boundary,
                created_at=utc_now(),
            )
        )
        await self.unit_of_work.commit()
        return text

    def _fit(self, text: str, budget: int) -> str | None:
        """把一段文字截到预算以内，截断处用省略号标出来。"""
        if self._cost_text("system", text) <= budget:
            return text
        low, high = 0, len(text)
        while low < high:
            middle = (low + high + 1) // 2
            if self._cost_text("system", text[:middle] + "…") <= budget:
                low = middle
            else:
                high = middle - 1
        return text[:low] + "…" if low else None

    async def _visible_segments(self, node_id: str) -> list[Segment]:
        """沿着带对话的线往上找，来处在前，自己在最后。"""
        target = await self.node_repo.get_by_id(node_id)
        if target is None:
            raise InvalidReferenceError("Node ancestry is incomplete")
        nodes = {node.id: node for node in await self.node_repo.get_by_region(target.region_id)}
        try:
            visible = visible_sources(nodes, node_id)
        except ValueError as error:
            raise InvalidReferenceError(str(error)) from error

        segments: list[Segment] = []
        for node, anchors in visible:
            messages = [m for m in await self.message_repo.get_by_node(node.id) if m.status == "completed"]
            if anchors is not None:
                seen = [message.seq for message in messages if message.id in anchors]
                if len(seen) != len(anchors):
                    raise InvalidReferenceError("Fork anchor is not visible")
                messages = [message for message in messages if message.seq <= max(seen)]
            segments.append((node, messages))
        return segments
