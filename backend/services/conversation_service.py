import uuid
from contextlib import aclosing
from dataclasses import dataclass, replace
from time import perf_counter
from typing import AsyncIterator, Callable, Literal

from anyio import CancelScope

from domain.context_policy import Restrictions, task_kind
from domain.datetime_utils import utc_now
from domain.evidence import content_revision
from domain.study import StudyChoice
from domain.insight_port import InspirationLink
from domain.events import MessageAppended
from domain.figures import Choice, Focus
from domain.message import ContextTrace, Message
from domain.node import Node
from domain.references import Selection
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
from services.context_native import NativeContext
from services.capsule_references import ReferenceService
from services.errors import ConflictError, ContextBudgetExceeded, InvalidReferenceError, NotFoundError, assert_unlocked
from services.profile_service import require_model_version
from services.figure_service import FigureService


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
        references: ReferenceService | None = None,
        model_version: int = 0,
        figures: FigureService | None = None,
        inspiration: InspirationLink | None = None,
        profile_valid: Callable[[], bool] | None = None,
    ):
        self.message_repo = message_repo
        self.llm_client = llm_client
        self.event_bus = event_bus
        self.node_repo = node_repo
        self.generation_repo = generation_repo
        self.history = history
        self.context_manager = context_manager
        self.unit_of_work = unit_of_work
        self.references = references
        self.model_version = model_version
        self.figures = figures
        self.inspiration = inspiration
        self.profile_valid = profile_valid

    async def get_messages(self, node_id: str, region_id: str | None = None) -> list[Message]:
        node = await self.node_repo.get_by_id(node_id)
        if node is None or (region_id is not None and node.region_id != region_id):
            raise NotFoundError("节点不存在，可能已被删除")
        messages = await self.message_repo.get_by_node(node_id)
        if region_id is not None:
            current = await self.node_repo.get_by_id(node_id)
            if current is None or current.region_id != region_id or current.adoption_version != node.adoption_version:
                raise NotFoundError("这段对话已移出该区域")
        return messages

    async def get_request(self, node_id: str, request_id: str) -> list[Message]:
        if await self.node_repo.get_by_id(node_id) is None:
            raise NotFoundError("节点不存在，可能已被删除")
        return await self.message_repo.get_by_request(node_id, request_id)

    async def _previous(
        self, node_id: str, content: str, request_id: str | None, selection: Selection | None, choice: Choice,
    ) -> tuple[Message | None, Message | None]:
        existing = await self.message_repo.get_by_request(node_id, request_id) if request_id else []
        question = next((message for message in existing if message.role == "user"), None)
        answer = next((message for message in existing if message.role == "assistant"), None)
        if existing and question is None:
            raise ConflictError("这个请求编号已经被别的消息用过", "request_reused")
        if question:
            refs = question.context.reference_ids if question.context else ()
            trace = question.context
            target = Focus(trace.figure_id, trace.figure_revision) if trace and trace.figure_id and trace.figure_revision else None
            if target and not choice.focus and (not answer or answer.status != "completed"):
                raise ConflictError("请重新选择上次追问的图示后再试", "figure_required")
            if choice.focus and choice.focus != target:
                raise ConflictError("同一个请求编号不能换图或换版本", "request_reused")
            if refs and selection is None and (answer is None or answer.status != "completed"):
                raise ConflictError("上一次参考了研究区域，重新生成前请再次勾选资料", "references_required")
            if question.content != content.strip() or selection and set(refs) != set(selection.ids):
                raise ConflictError("同一个请求编号对应了不同的问题或资料。换资料请另发一问", "request_reused")
        return question, answer

    async def assert_submission_allowed(
        self, node_id: str, content: str, request_id: str | None = None, selection: Selection | None = None,
        model_version: int | None = None, choice: Choice = Choice("off"),
        restrictions: Restrictions = Restrictions(), study: StudyChoice | None = None,
    ) -> None:
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        original, previous = await self._previous(node_id, content, request_id, selection, choice)
        if previous and previous.status == "completed":
            return  # 重放已有结果只读，融合冻结也不影响取回，不读取卡片或重新付费。
        assert_unlocked(node)
        if await self.generation_repo.get(node_id):
            raise ConflictError("这个节点正在生成回答，请等它完成")
        require_model_version(self.model_version, model_version)
        if selection and not self.references:
            raise InvalidReferenceError("暂时无法核对参考资料")
        reference = await self.references.material(node_id, content, selection) if selection and self.references else None
        opening = await self.context_manager.opening_cost(node_id)
        instruction = await self.figures.prepare(node_id, content, choice) if self.figures else None
        allowed = self.context_manager.afford(instruction, content, opening, reference)
        self.context_manager.assert_fits(content.strip(), opening, reference, allowed)
        restrictions, study = restrictions.retry(original.context if original else None, study)
        if isinstance(self.context_manager, NativeContext) and (
            task_kind(content) in ("literal", "code") or restrictions.active and (opening or choice.focus)
        ):
            plan = await self.context_manager.plan(node_id, content.strip(), original.seq if original else None,
                                                   reference, allowed, study, restrictions)
            if plan.missing:
                raise ContextBudgetExceeded(f"所选原文超出输入预算约 {plan.missing} token，请指定更短的片段或提高输入预算")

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
        selection: Selection | None = None,
        model_version: int | None = None,
        choice: Choice = Choice("off"),
        study: StudyChoice | None = None,
        inspiration_token: str | None = None,
        restrictions: Restrictions = Restrictions(),
    ) -> AsyncIterator[ConversationEvent]:
        began = perf_counter()
        request_id = request_id or str(uuid.uuid4())
        if not content.strip():
            raise InvalidReferenceError("问题不能为空")
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")

        active = await self.generation_repo.get(node_id)
        if active:
            raise ConflictError("这个节点正在生成回答，请等它完成")

        user_message, assistant_message = await self._previous(node_id, content, request_id, selection, choice)
        if assistant_message and assistant_message.status == "completed":
            yield ConversationEvent(
                "done",
                message_id=assistant_message.id,
                request_id=request_id,
                context=assistant_message.context,
            )
            return

        require_model_version(self.model_version, model_version)
        restrictions, study = restrictions.retry(user_message.context if user_message else None, study)
        frozen = restrictions.saved(study)
        chunks: list[str] = []
        reference = None
        try:
            # 这几步要么都做完，要么都不做：中途被打断的话，节点会被锁住却没有人负责解锁
            with CancelScope(shield=True):
                # 先拿到写锁再看一眼：另一个窗口可能刚把它拿去融合了
                held = await self.node_repo.get_by_id(node_id, for_update=True)
                if held is None:
                    raise NotFoundError("节点不存在，可能已被删除")
                assert_unlocked(held)
                # 在预检到拿锁之间，另一个窗口可能完成了同一请求。不能把完整回答重新标成生成中。
                checked = await self._previous(node_id, content, request_id, selection, choice)
                if (user_message, assistant_message) != checked:
                    raise ConflictError("这条提问的状态已经变化，请重新打开对话", "request_changed")
                if selection:
                    if not self.references:
                        raise InvalidReferenceError("暂时无法核对参考资料")
                    reference = await self.references.material(node_id, content, selection)
                instruction = await self.figures.prepare(node_id, content, choice) if self.figures else None
                if instruction or reference:
                    opening = await self.context_manager.opening_cost(node_id)
                    instruction = self.context_manager.afford(instruction, content, opening, reference)
                    self.context_manager.assert_fits(content.strip(), opening, reference, instruction)
                if self.profile_valid and not self.profile_valid():
                    raise ConflictError("模型或账号已经变化，请核对接收方后重新发送。")
                if self.context_manager.study:
                    await self.history.prepare(held.region_id)
                if user_message is not None and (frozen or user_message.context and user_message.context.audit):
                    prior = replace(user_message.context or ContextTrace(), restrictions=frozen, audit=None)
                    user_message = replace(user_message, context=prior if prior != ContextTrace() else None)
                    await self.message_repo.update(user_message)
                if user_message is None:
                    user_message = await self.message_repo.save(
                        Message(
                            id=str(uuid.uuid4()),
                            node_id=node_id,
                            role="user",
                            content=content.strip(),
                            # 没来得及写下回答就中断时，重试也必须重新勾选。
                            context=ContextTrace(
                                reference_ids=reference.ids if reference else (),
                                figure_id=choice.focus.id if choice.focus else None,
                                figure_revision=choice.focus.revision if choice.focus else None,
                                restrictions=frozen,
                            ) if reference or choice.focus or frozen else None,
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
                if self.context_manager.study:
                    through = await self.context_manager.study.store.begin(held.region_id, node_id, user_message.id)
                    if inspiration_token and self.inspiration and not checked[0]:
                        await self.inspiration.link(held, inspiration_token, user_message, through)
                    if study:
                        study = replace(study, cutoff=through)
                await self.unit_of_work.commit()
                if self.references:
                    self.references.drafts.revoke(node_id)
        except RepositoryIntegrityError as error:
            await self.unit_of_work.rollback()
            raise ConflictError("这个节点正在生成回答，请等它完成") from error
        except ValueError:
            await self.unit_of_work.rollback()
            raise

        audit = None
        try:
            if reference or instruction or study or restrictions.active:
                built = await self.context_manager.build(node_id, user_message.id, reference, instruction, study, restrictions)
                if reference and self.references:
                    await self.references.recheck(node_id, content, reference)
            else:
                built = await self.context_manager.build(node_id, current_message_id=user_message.id)
            if built.trace.knowledge_ids:
                await self.context_manager.recheck_cards(node_id, built.trace)
            if built.trace.study_seqs and self.context_manager.study:
                await self.context_manager.study.recheck(node, built.trace.study_seqs)
            if isinstance(self.context_manager, NativeContext):
                await self.context_manager.recheck_scope(node_id, built.trace)
                if instruction and instruction.focus and self.figures:
                    again = await self.figures.prepare(node_id, content, choice)
                    if not again or again != instruction:
                        raise ConflictError("图示或参数已变化，请核对后重新发送。")
            if self.profile_valid and not self.profile_valid():
                raise ConflictError("模型或账号已经变化，请核对接收方后重新发送。")
            audit = built.trace.audit
            sent = perf_counter()
            if audit is not None:
                audit.update(status="unknown", chatCalls=1, beforeSendMs=round((sent - began) * 1000, 2))
            # aclosing：停止时立刻断开和模型的连接，不让它在后台继续生成、继续计费
            async with aclosing(self.llm_client.chat_stream(built.messages)) as stream:
                async for chunk in stream:
                    if chunk:
                        if audit is not None and not chunks:
                            first = perf_counter()
                            audit.update(firstTokenMs=round((first - began) * 1000, 2), modelWaitMs=round((first - sent) * 1000, 2))
                        chunks.append(chunk)
                        yield ConversationEvent("delta", text=chunk, request_id=request_id)
            response = "".join(chunks)
            if not response.strip():
                raise LLMError("llm_failed", "模型没有返回内容，请重试")
            if audit is not None:
                audit.update(status="completed", elapsedMs=round((perf_counter() - began) * 1000, 2),
                             outputEstimate=self.context_manager.token_estimator.estimate(response))
            assistant_message = replace(
                assistant_message, content=response, status="completed", context=built.trace
            )
            with CancelScope(shield=True):
                await self._record(node, user_message, assistant_message, "completed")
                await self.message_repo.update(assistant_message)
                if self.inspiration and (inspiration_token or checked[0]):
                    await self.inspiration.complete(held, user_message.id, assistant_message.id)
                if self.context_manager.study:
                    await self.context_manager.study.store.enqueue(node_id, assistant_message.id, content_revision(response))
                if self.figures and instruction:
                    await self.figures.capture(assistant_message, instruction)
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
                if audit is not None:
                    audit.update(status="partial" if chunks else "unknown", elapsedMs=round((perf_counter() - began) * 1000, 2))
                    assistant_message = replace(assistant_message, context=built.trace)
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
                        replace(persisted, content="".join(chunks), status="interrupted", context=assistant_message.context)
                    )
                else:
                    if isinstance(self.context_manager, NativeContext):
                        audit = assistant_message.context.audit if assistant_message.context else {"status": "notSent"}
                        info = replace(question.context or ContextTrace(), audit=audit)
                        await self.message_repo.update(replace(question, context=info))
                    await self.message_repo.delete(persisted.id)
            await self.generation_repo.release(assistant_message.node_id)
            await self.unit_of_work.commit()
        except Exception:
            await self.unit_of_work.rollback()
