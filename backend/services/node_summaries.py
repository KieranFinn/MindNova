"""放不下的较早内容，压成一段摘要带上。有现成的就用，没有才请模型写一份存下来。"""

import logging
import uuid
from typing import Callable

from domain.context_window import base_summary, covering_summary, digest, fold_boundary
from domain.datetime_utils import utc_now
from domain.message import Message
from domain.node import Node
from domain.node_summary import NodeSummary
from domain.ports import LLMClient, NodeSummaryRepository, UnitOfWork
from services import prompts

logger = logging.getLogger(__name__)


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


class NodeSummaries:
    def __init__(
        self,
        repo: NodeSummaryRepository,
        summarizer: MessageSummarizer,
        unit_of_work: UnitOfWork,
        cost: Callable[[Message], int],
    ):
        self.repo = repo
        self.summarizer = summarizer
        self.unit_of_work = unit_of_work
        self.cost = cost

    async def find(self, node: Node, visible: list[Message], kept: list[Message]) -> str | None:
        """已经写好、正好用得上的那份。没有就是空，不会去写。"""
        omitted = visible[: len(visible) - len(kept)]
        ready = covering_summary(await self.repo.list_by_node(node.id), omitted[-1].seq, visible[-1].seq)
        return ready.content if ready else None

    async def get(self, node: Node, visible: list[Message], kept: list[Message]) -> str:
        """没有现成的就请模型写，调用一次。写不成也不耽误提问，改用每句开头拼成的梗概。"""
        if ready := await self.find(node, visible, kept):
            return ready
        omitted = visible[: len(visible) - len(kept)]
        base = base_summary(await self.repo.list_by_node(node.id), omitted[-1].seq)
        covered = base.through_seq if base else 0
        boundary = fold_boundary(visible, kept, self.cost)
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

        await self.repo.save(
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
