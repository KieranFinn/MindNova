import uuid
from contextlib import aclosing
from dataclasses import dataclass, replace
from typing import AsyncIterator, Literal

from anyio import CancelScope

from domain.datetime_utils import utc_now
from domain.events import MessageAppended
from domain.message import ContextTrace, Message
from domain.node import Node
from domain.ports import (
    EventBus,
    GenerationRepository,
    History,
    LLMClient,
    LLMError,
    MessageRepository,
    NodeRepository,
    RepositoryIntegrityError,
    UnitOfWork,
)
from services.context_manager import ContextManager
from services.errors import ConflictError, InvalidReferenceError, NotFoundError, assert_unlocked


@dataclass(frozen=True)
class ConversationEvent:
    kind: Literal["delta", "done"]
    text: str = ""
    message_id: str | None = None
    request_id: str | None = None
    context: ContextTrace | None = None


class ConversationService:
    def __init__(
        self,
        message_repo: MessageRepository,
        llm_client: LLMClient,
        event_bus: EventBus,
        context_manager: ContextManager,
        node_repo: NodeRepository,
        generation_repo: GenerationRepository,
        history: History,
        unit_of_work: UnitOfWork,
    ):
        self.message_repo = message_repo
        self.llm_client = llm_client
        self.event_bus = event_bus
        self.node_repo = node_repo
        self.generation_repo = generation_repo
        self.history = history
        self.context_manager = context_manager
        self.unit_of_work = unit_of_work

    async def get_messages(self, node_id: str) -> list[Message]:
        if await self.node_repo.get_by_id(node_id) is None:
            raise NotFoundError("节点不存在，可能已被删除")
        return await self.message_repo.get_by_node(node_id)

    async def get_request(self, node_id: str, request_id: str) -> list[Message]:
        if await self.node_repo.get_by_id(node_id) is None:
            raise NotFoundError("节点不存在，可能已被删除")
        return await self.message_repo.get_by_request(node_id, request_id)

    async def assert_submission_allowed(self, node_id: str, content: str) -> None:
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        assert_unlocked(node)
        if node.virtual and content.strip() == node.suggested_question:
            raise ConflictError("请先用自己的话改写预设提问")
        if await self.generation_repo.get(node_id):
            raise ConflictError("这个节点正在生成回答，请等它完成")
        self.context_manager.assert_fits(content, await self.context_manager.opening_cost(node_id))

    async def send_message(
        self,
        node_id: str,
        content: str,
        request_id: str | None = None,
    ) -> AsyncIterator[str]:
        async for event in self.stream_message(node_id, content, request_id):
            if event.kind == "delta":
                yield event.text

    async def stream_message(
        self,
        node_id: str,
        content: str,
        request_id: str | None = None,
    ) -> AsyncIterator[ConversationEvent]:
        request_id = request_id or str(uuid.uuid4())
        if not content.strip():
            raise InvalidReferenceError("问题不能为空")
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")

        active = await self.generation_repo.get(node_id)
        if active:
            raise ConflictError("这个节点正在生成回答，请等它完成")

        existing = await self.message_repo.get_by_request(node_id, request_id)
        user_message = next((message for message in existing if message.role == "user"), None)
        assistant_message = next((message for message in existing if message.role == "assistant"), None)
        if existing and user_message is None:
            raise ConflictError("这个请求编号已经被别的消息用过")
        if user_message and user_message.content != content.strip():
            raise ConflictError("同一个请求编号对应了不同的内容")
        if assistant_message and assistant_message.status == "completed":
            yield ConversationEvent(
                "done",
                message_id=assistant_message.id,
                request_id=request_id,
                context=assistant_message.context,
            )
            return

        chunks: list[str] = []
        try:
            # 这几步要么都做完，要么都不做：中途被打断的话，节点会被锁住却没有人负责解锁
            with CancelScope(shield=True):
                # 先拿到写锁再看一眼：另一个窗口可能刚把它拿去融合了
                held = await self.node_repo.get_by_id(node_id, for_update=True)
                if held is None:
                    raise NotFoundError("节点不存在，可能已被删除")
                assert_unlocked(held)
                if user_message is None:
                    user_message = await self.message_repo.save(
                        Message(
                            id=str(uuid.uuid4()),
                            node_id=node_id,
                            role="user",
                            content=content.strip(),
                            created_at=utc_now(),
                            request_id=request_id,
                        )
                    )
                if assistant_message is None:
                    assistant_message = await self.message_repo.save(
                        Message(
                            id=str(uuid.uuid4()),
                            node_id=node_id,
                            role="assistant",
                            content="",
                            status="generating",
                            created_at=utc_now(),
                            request_id=request_id,
                        )
                    )
                else:
                    assistant_message = replace(assistant_message, content="", status="generating")
                    await self.message_repo.update(assistant_message)
                await self.generation_repo.acquire(node_id, request_id, utc_now())
                await self.unit_of_work.commit()
        except RepositoryIntegrityError as error:
            await self.unit_of_work.rollback()
            raise ConflictError("这个节点正在生成回答，请等它完成") from error
        except (ConflictError, NotFoundError):
            await self.unit_of_work.rollback()
            raise

        try:
            built = await self.context_manager.build(node_id, current_message_id=user_message.id)
            # aclosing：停止时立刻断开和模型的连接，不让它在后台继续生成、继续计费
            async with aclosing(self.llm_client.chat_stream(built.messages)) as stream:
                async for chunk in stream:
                    if chunk:
                        chunks.append(chunk)
                        yield ConversationEvent("delta", text=chunk, request_id=request_id)
            response = "".join(chunks)
            if not response.strip():
                raise LLMError("llm_failed", "模型没有返回内容，请重试")
            assistant_message = replace(
                assistant_message, content=response, status="completed", context=built.trace
            )
            with CancelScope(shield=True):
                await self._record(node, user_message, assistant_message, "completed")
                await self.message_repo.update(assistant_message)
                await self.generation_repo.release(node_id)
                await self.unit_of_work.commit()
                await self.event_bus.publish(MessageAppended(node_id, assistant_message.id))
            yield ConversationEvent(
                "done",
                message_id=assistant_message.id,
                request_id=request_id,
                context=assistant_message.context,
            )
        except BaseException:
            # 用户按停止时连接断开，外层会取消之后的每一次等待；
            # 不加保护，下面的保存也会被取消，节点就一直停在“正在生成”
            with CancelScope(shield=True):
                await self._interrupt(node, user_message, assistant_message, chunks)
            raise

    async def _record(self, node: Node, question: Message, answer: Message | None, status: str) -> None:
        # 回答期间，灵感胶囊可能已经放进了某个区域
        current = await self.node_repo.get_by_id(node.id)
        if current:
            await self.history.record(
                current.region_id, "ask", node.id,
                question=question.id, answer=answer.id if answer else None, status=status,
            )

    async def _interrupt(
        self, node: Node, question: Message, assistant_message: Message, chunks: list[str]
    ) -> None:
        try:
            await self.unit_of_work.rollback()
            persisted = await self.message_repo.get_by_id(assistant_message.id)
            # 已经完整存好的不动：用户可能恰好在收到最后一个字时关掉页面
            if persisted and persisted.status == "generating":
                await self._record(node, question, persisted if chunks else None, "interrupted")
                if chunks:
                    await self.message_repo.update(
                        replace(persisted, content="".join(chunks), status="interrupted")
                    )
                else:
                    await self.message_repo.delete(persisted.id)
            await self.generation_repo.release(assistant_message.node_id)
            await self.unit_of_work.commit()
        except Exception:
            await self.unit_of_work.rollback()
