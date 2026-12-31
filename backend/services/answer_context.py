"""分析、图解和练习的问答范围。客户端只给锚点，模型看不到数据库编号、学习记录或后面的对话。"""
import json
from collections.abc import AsyncGenerator, Callable
from contextlib import aclosing, contextmanager
from dataclasses import dataclass

from domain.evidence import completed_turns, content_revision
from domain.figure_blocks import prose
from domain.illustration_run import output
from domain.message import LLMMessage, Message, OFFLINE_NOTE
from domain.model_json import read_object
from domain.model_profiles import ModelProfile
from domain.ports import GenerationRepository, LLMClient, LLMOutputLimit, MessageRepository, NodeRepository, RepositoryIntegrityError
from services.visibility import visible_segments
from services.inference_timing import first_chunk
from services.errors import AnalysisValidationError, ConflictError, ContextBudgetExceeded, InvalidReferenceError, NotFoundError, assert_unlocked
from services.tokens import CharTokenEstimator

_MAX_OUTPUT = 65536


async def completed_assistant(messages: MessageRepository, node_id: str, message_id: str) -> Message:
    message = await messages.get_by_id(message_id)
    if message is None:
        raise NotFoundError("消息不存在，可能已被删除")
    if message.node_id != node_id or message.role != "assistant":
        raise InvalidReferenceError("只能分析当前节点里的回答")
    if message.status != "completed":
        raise ConflictError("这条回答还没有生成完，不能分析")
    return message


def shorten(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    tail = limit // 4
    return text[:limit-tail-5] + "〔节选〕" + text[-tail:]


@dataclass(frozen=True)
class Source:
    node_id: str
    region_id: str
    message_id: str
    revision: str


@contextmanager
def generating(creating: set[tuple[str, str]], source: Source, busy: str, changed: tuple[str, str]):
    """同一条回答的讲解与练习共用写入权。取消、校验失败或存储冲突后都能再试。"""
    key = (source.node_id, source.message_id)
    if key in creating:
        raise ConflictError("这条回答正在生成图解或练习，请稍后查看。", busy)
    creating.add(key)
    try:
        yield
    except RepositoryIntegrityError as error:
        raise ConflictError(*changed) from error
    finally:
        creating.discard(key)


@dataclass(frozen=True)
class Material:
    question: str
    answer: str
    question_id: str
    revision: str
    adoption: int | None
    history: tuple[tuple[str, str], ...]


def model_input(material: Material, profile: ModelProfile, prompt: str, extra: dict, *,
                purpose: str = "图解", html: bool = False) -> list[LLMMessage]:
    """保留完整任务和输出协议，再按预算节选对话，绝不发送本机标识和执行缓存。"""
    if profile.output_limit and profile.output_limit < 5000:
        kind = "HTML" if html else "JSON"
        prompt += f"\n输出上限为 {profile.output_limit} tokens。用短句，省略非必需内容，保证 {kind} 闭合。"
    budget = min(16000, profile.input_budget or 16000)
    estimator = CharTokenEstimator()
    # 选区已经过全文核验。这里先去掉即使只有 ASCII 也装不下的部分，避免反复编码超长输入。
    selection = extra.get("selection")
    if isinstance(selection, str) and len(selection) > budget * 4:
        extra = {**extra, "selection": shorten(selection, max(64, budget * 4))}
    q, a = material.question, material.answer
    history = [{"question": question, "answer": answer} for question, answer in material.history]
    while True:
        target = {"question": q, "answer": a}
        body = json.dumps({"history": history, "target": target, **extra}, ensure_ascii=False, separators=(",", ":"))
        messages = [LLMMessage(role="system", content=prompt), LLMMessage(role="user", content=body)]
        cost = estimator.estimate_messages(messages)
        if cost <= budget:
            return messages
        if "parts" in extra:
            extra = {k: v for k, v in extra.items() if k != "parts"}
        elif isinstance(node := extra.get("node"), dict) and len(node.get("分叉原文", "")) > 100:
            text = node["分叉原文"]
            extra = {**extra, "node": {**node, "分叉原文": shorten(text, max(100, len(text)//2))}}
        elif len(history) > 2:
            history.pop(1)
        elif len(history) > 1:
            history.pop(0)
        elif len(q) > 240 or len(a) > 640:
            q = shorten(q, max(240, len(q)*2//3))
            a = shorten(a, max(640, len(a)*2//3))
        elif history:
            history.clear()
        elif isinstance(selected := extra.get("selection"), str):
            # 先保选区，再为模板和本轮问题留出空间。估算 JSON 转义之后的大小，每轮重新核算。
            if len(selected) <= 64:
                raise ContextBudgetExceeded("当前模型的输入预算不足以容纳预测所需的最短选区。")
            size = estimator.estimate(json.dumps(selected, ensure_ascii=False))
            keep = len(selected) * (size - (cost - budget)) // max(size, 1)
            extra = {**extra, "selection": shorten(selected, max(64, min(keep, len(selected) * 99 // 100)))}
        else:
            raise InvalidReferenceError(f"当前聊天模型的输入预算不足以容纳{purpose}模板和这条回答，请调整输入预算。")


@dataclass(frozen=True)
class AnswerModel:
    """同一条回答的图解或练习限本次授权。每次发送前复核。"""
    profile: ModelProfile
    client: LLMClient
    guard: Callable[[], None]
    progress: Callable[[str], None]
    request_id: str | None = None
    model_version: int | None = None

    async def chunks(self, messages: list[LLMMessage], purpose: str = "图解", *, html: bool = False) -> AsyncGenerator[str, None]:
        self.guard()
        structured = not html and "structured" in self.profile.capabilities
        size = 0
        async with aclosing(self.client.chat_stream(messages, json_output=structured)) as stream:
            async for chunk in stream:
                first_chunk(chunk)
                output(chunk)
                size += len(chunk.encode("utf-8"))
                if size > _MAX_OUTPUT:
                    raise AnalysisValidationError(f"模型返回的{purpose}过大，已停止接收。原回答不受影响。")
                yield chunk

    async def ask(self, messages: list[LLMMessage], purpose: str = "图解", *,
                  emit: Callable[[str], None] | None = None,
                  recover_limit: Callable[[str], dict] | None = None) -> dict:
        chunks: list[str] = []
        async with aclosing(self.chunks(messages, purpose)) as stream:
            try:
                async for chunk in stream:
                    chunks.append(chunk)
                    if emit:
                        emit(chunk)
            except LLMOutputLimit:
                if recover_limit and (saved := recover_limit("".join(chunks))):
                    return saved
                raise
        result = read_object("".join(chunks))
        if not result:
            raise AnalysisValidationError("模型未返回可用的 JSON 对象，本次未修改已有内容。")
        return result


async def material_for(src: Source, nodes: NodeRepository, repository: MessageRepository,
                       generations: GenerationRepository, changed: tuple[str, str], *,
                       write: bool = False, check_busy: bool = True) -> Material:
    node = await nodes.get_by_id(src.node_id, for_update=write)
    if not node or node.region_id != src.region_id:
        raise NotFoundError("这段对话已经移走或删除。")
    assert_unlocked(node)
    if (not write or check_busy) and await generations.get(src.node_id):
        raise ConflictError("请在回答结束后再操作。", "answer_busy")
    answer = await repository.get_by_id(src.message_id)
    if not answer or answer.node_id != node.id or answer.status != "completed" or answer.role != "assistant":
        raise NotFoundError("请选择已经完成的回答。")
    if content_revision(answer.content) != src.revision:
        raise ConflictError(*changed)
    history = []
    for segment, messages in await visible_segments(nodes, repository, node, through=answer.seq):
        if segment.region_id != src.region_id:
            raise ConflictError(*changed)
        turns, _ = completed_turns(messages)
        for turn in turns:
            question, reply = turn.question, turn.answer
            if question.seq >= reply.seq:
                continue
            q = prose(question.content)
            a = prose(reply.content).removesuffix(OFFLINE_NOTE).strip()
            if reply.id == answer.id and segment.id == node.id:
                if len(history) > 9:
                    history = history[:1] + history[-8:]
                return Material(shorten(q, 2600), shorten(a, 8000), question.id, content_revision(question.content),
                                node.adoption_version, tuple(history))
            if not reply.content.endswith(OFFLINE_NOTE):
                history.append((shorten(q, 520), shorten(a, 1100)))
    raise InvalidReferenceError("无法核对这条回答对应的原问题，已停止生成。")
