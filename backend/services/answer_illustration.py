"""同一条回答只生成一次。按原分支和所点回答截断材料，场景、锚点、调用回执原子保存。"""
import json
from collections.abc import Callable
from contextlib import aclosing
from dataclasses import dataclass
from uuid import uuid4

from anyio import to_thread

from domain.evidence import completed_turns, content_revision
from domain.figure_blocks import ANSWER_SLOT, prose
from domain.casewalk import WalkError, check_scene_steps, normalize_walk
from domain.figure_review import Reviewed, connections, initial, issues, original_decisions, outline, parameters, review
from domain.figure_specs import MAX_SPEC_BYTES, Spec
from domain.figures import Anchor, Figure, valid_state
from domain.illustration_plan import IllustrationStore
from domain.message import LLMMessage, OFFLINE_NOTE
from domain.model_json import read_object
from domain.model_profiles import ModelProfile
from domain.ports import GenerationRepository, LLMClient, MessageRepository, NodeRepository, RepositoryIntegrityError
from services.context_manager import visible_segments
from services.errors import AnalysisValidationError, ConflictError, InvalidReferenceError, NotFoundError, assert_unlocked
from services.scene_prompt import (
    CASE_PROMPT, DATA_CASE, DECISION_CASE, GRAPH_CASE, REVIEW_PROMPT, SCENE_CASE, SCENE_PROMPT,
)
from services.tokens import CharTokenEstimator

_BUSY = ("这条回答正在生成图解，请稍后查看。", "illustration_busy")
_CHANGED = ("这条回答的图解或上下文已有变化，请重新读取后再试。", "illustration_changed")
_MAX_OUTPUT = 65536


def _short(text: str, limit: int) -> str:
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


@dataclass(frozen=True)
class Material:
    question: str
    answer: str
    question_id: str
    revision: str
    adoption: int | None
    history: tuple[tuple[str, str], ...]


def _request(material: Material, profile: ModelProfile, prompt: str, extra: Spec) -> list[LLMMessage]:
    """保留完整图形和当前步骤协议，再按预算节选对话，绝不发送本机标识和执行缓存。"""
    if profile.output_limit and profile.output_limit < 5000:
        prompt += f"\n输出上限为 {profile.output_limit} tokens。用短句，减少次要部件或旁支，保证 JSON 闭合。"
    budget = min(16000, profile.input_budget or 16000)
    estimator = CharTokenEstimator()
    q, a = material.question, material.answer
    history = [{"question": question, "answer": answer} for question, answer in material.history]
    while True:
        target = {"question": q, "answer": a}
        body = json.dumps({"history": history, "target": target, **extra}, ensure_ascii=False, separators=(",", ":"))
        messages = [LLMMessage(role="system", content=prompt), LLMMessage(role="user", content=body)]
        if estimator.estimate_messages(messages) <= budget:
            return messages
        if len(history) > 2:
            history.pop(1)
        elif len(history) > 1:
            history.pop(0)
        elif len(q) > 240 or len(a) > 640:
            q = _short(q, max(240, len(q)*2//3))
            a = _short(a, max(640, len(a)*2//3))
        elif history:
            history.clear()
        else:
            raise InvalidReferenceError("当前聊天模型的输入预算不足以容纳图解模板和这条回答，请调整输入预算。")


async def _call(messages: list[LLMMessage], profile: ModelProfile, model: LLMClient) -> Spec:
    structured = "structured" in profile.capabilities
    chunks: list[str] = []
    size = 0
    async with aclosing(model.chat_stream(messages, json_output=structured)) as stream:
        async for chunk in stream:
            size += len(chunk.encode("utf-8"))
            if size > _MAX_OUTPUT:
                raise AnalysisValidationError("模型返回的图解过大，已停止接收。原回答不受影响。")
            chunks.append(chunk)
    result = read_object("".join(chunks))
    if not result:
        raise AnalysisValidationError("模型返回的内容不完整，本次未改动原图和回答。")
    return result


def _evidence(messages: list[LLMMessage]) -> str:
    # 只用真正发送的原始问答核实数值，排除附加图形中的下标、参数和机器字段。
    data = json.loads(messages[1]["content"])
    return "\n".join(text for turn in [*data["history"], data["target"]] for text in turn.values())


def _briefing(verified: Reviewed) -> tuple[str, Spec]:
    data = outline(verified.spec)
    extra = {"review": verified.review, "figure": data, "current": verified.params}
    if "nodes" in data:
        extra["adjacency"] = connections(data)
        return CASE_PROMPT + GRAPH_CASE, extra
    prompt = CASE_PROMPT + (SCENE_CASE if "objects" in data else DATA_CASE)
    if verified.decisions:
        extra["decisions"] = verified.decisions
        prompt += DECISION_CASE
    return prompt, extra


def _attach(verified: Reviewed, result: Spec) -> Spec:
    # 只信任审图阶段通过校验的结构、原始参数和本地差异。第二次输出无权修改它们。
    raw = {k: result.get(k) for k in ("given", "aim", "steps")}
    raw.update(review=verified.review, changes=verified.changes, baseline=verified.params, decisions=verified.decisions)
    walk = normalize_walk(verified.spec, raw)
    check_scene_steps(verified.spec, walk)
    spec = {**verified.spec, "walk": walk}
    if len(json.dumps(spec, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()) > MAX_SPEC_BYTES:
        raise WalkError("图解与讲解合计超出大小限制")
    return spec


async def _review(material: Material, profile: ModelProfile, model: LLMClient, figure: Figure | None) -> Reviewed:
    if profile.settings.provider == "fake" or not profile.settings.ready:
        raise InvalidReferenceError("图解需要已连接的聊天模型。可以在「设置」里配置当前对话。")
    if figure is None:
        messages = _request(material, profile, SCENE_PROMPT, {})
        result = await _call(messages, profile, model)
        return await to_thread.run_sync(initial, result, _evidence(messages))
    spec = figure.spec
    extra = {"figure": outline(spec), "flags": issues(spec), "current": parameters(spec, figure.state)}
    if choices := original_decisions(spec):
        extra["decisions"] = choices
    if spec.get("lesson"):
        extra["previous"] = [{k: row[k] for k in ("focus", "choices", "next", "at", "title") if k in row}
                             for row in spec["lesson"]]
    messages = _request(material, profile, REVIEW_PROMPT, extra)
    result = await _call(messages, profile, model)
    return await to_thread.run_sync(review, spec, figure.state, result, _evidence(messages))


async def _explain(material: Material, profile: ModelProfile, model: LLMClient, checked: Reviewed) -> Spec:
    prompt, extra = _briefing(checked)
    messages = _request(material, profile, prompt, extra)
    result = await _call(messages, profile, model)
    return await to_thread.run_sync(_attach, checked, result)


def _invalid(error: Exception) -> AnalysisValidationError:
    safe = ("模型返回了静态结构", "模型没有把", "调节器没有", "当前模型没有", "图表数值无法")
    reason = str(error) if isinstance(error, WalkError) or str(error).startswith(safe) else "图解结构、数据或运动公式未通过校验"
    return AnalysisValidationError(reason + "。本次未改变原图或回答。")


class AnswerIllustrations:
    def __init__(self, store: IllustrationStore, nodes: NodeRepository, messages: MessageRepository,
                 generations: GenerationRepository, creating: set[tuple[str, str]]):
        self.store = store
        self.nodes = nodes
        self.messages = messages
        self.generations = generations
        self.creating = creating

    async def _source(self, src: Source, *, write: bool = False, existing: str | None = None) -> Material:
        node = await self.nodes.get_by_id(src.node_id, for_update=write)
        if not node or node.region_id != src.region_id:
            raise NotFoundError("这段对话已经移走或删除。")
        assert_unlocked(node)
        if (not write or existing) and await self.generations.get(src.node_id):
            raise ConflictError("请在回答结束后再生成图解。", "answer_busy")
        answer = await self.messages.get_by_id(src.message_id)
        if not answer or answer.node_id != node.id or answer.status != "completed" or answer.role != "assistant":
            raise NotFoundError("请选择已经完成的回答。")
        if content_revision(answer.content) != src.revision:
            raise ConflictError(*_CHANGED)
        slots = await self.store.answer_slots(node.id, answer.id)
        if (not existing and ANSWER_SLOT in slots) or (existing and existing not in slots.values()):
            raise ConflictError(*_CHANGED)

        history = []
        for segment, messages in await visible_segments(self.nodes, self.messages, node.id):
            if segment.region_id != src.region_id:
                raise ConflictError(*_CHANGED)
            if segment.id == node.id:
                messages = [m for m in messages if m.seq <= answer.seq]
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
                    return Material(_short(q, 2600), _short(a, 8000), question.id, content_revision(question.content),
                                    node.adoption_version, tuple(history))
                if not reply.content.endswith(OFFLINE_NOTE):
                    history.append((_short(q, 520), _short(a, 1100)))
        raise InvalidReferenceError("无法核对这条回答对应的原问题，已停止生成。")

    async def create(self, source: Source, profile: ModelProfile, model: LLMClient,
                     *, progress: Callable[[str], None] | None = None) -> Figure:
        key = (source.node_id, source.message_id)
        if key in self.creating:
            raise ConflictError(*_BUSY)
        self.creating.add(key)
        try:
            material = await self._source(source)
            try:
                checked = await _review(material, profile, model, None)
                if await self._source(source) != material:
                    raise ConflictError(*_CHANGED)
                if progress:
                    progress("explaining")
                spec = await _explain(material, profile, model, checked)
            except (ConflictError, NotFoundError, InvalidReferenceError, AnalysisValidationError):
                raise
            except (ValueError, TypeError, ArithmeticError, RecursionError, KeyError) as error:
                raise _invalid(error) from error
            if await self._source(source, write=True) != material:
                raise ConflictError(*_CHANGED)
            figure = Figure(str(uuid4()), source.node_id, 1, 1, spec, {}, (Anchor(source.message_id, ANSWER_SLOT, 1),))
            await self.store.insert(figure)
            return figure
        except RepositoryIntegrityError as error:
            raise ConflictError(*_CHANGED) from error
        finally:
            self.creating.discard(key)

    async def recall(self, source: Source, key: str | None) -> Figure:
        node = await self.nodes.get_by_id(source.node_id)
        figure = await self.store.get(source.node_id, key) if key and node and node.region_id == source.region_id else None
        if not figure or Anchor(source.message_id, ANSWER_SLOT, 1) not in figure.anchors:
            raise NotFoundError("这条回答的图解已经移走或删除。")
        return figure

    async def existing(self, node_id: str, region_id: str, key: str) -> Figure:
        node = await self.nodes.get_by_id(node_id)
        row = await self.store.get(node_id, key) if node and node.region_id == region_id else None
        if not row:
            raise NotFoundError("图解已经移走或删除。")
        return row

    async def teach(self, node_id: str, region_id: str, figure_id: str, revision: int,
                    profile: ModelProfile, model: LLMClient, *, progress: Callable[[str], None] | None = None) -> Figure:
        """先审图、修图，再从校验后的唯一版本写案例。最后一次性提交，失败时保留旧图。"""
        figure = await self.existing(node_id, region_id, figure_id)
        if figure.revision != revision:
            raise ConflictError(*_CHANGED)
        answer = await self.messages.get_by_id(figure.anchors[0].message_id)
        if not answer or answer.node_id != node_id:
            raise ConflictError(*_CHANGED)
        src = Source(node_id, region_id, answer.id, content_revision(answer.content))
        key = (node_id, answer.id)
        if key in self.creating:
            raise ConflictError(*_BUSY)
        self.creating.add(key)
        try:
            material = await self._source(src, existing=figure.id)
            try:
                checked = await _review(material, profile, model, figure)
                # 第二次计费前重新核对材料与图，不持有写锁等待模型响应。
                now = await self.existing(node_id, region_id, figure_id)
                if now.revision != revision or await self._source(src, existing=figure.id) != material:
                    raise ConflictError(*_CHANGED)
                if progress:
                    progress("corrected" if checked.changes else "explaining")
                spec = await _explain(material, profile, model, checked)
            except (ConflictError, NotFoundError, InvalidReferenceError, AnalysisValidationError):
                raise
            except (ValueError, TypeError, ArithmeticError, RecursionError, KeyError) as error:
                raise _invalid(error) from error
            if await self._source(src, write=True, existing=figure.id) != material:
                raise ConflictError(*_CHANGED)
            versions = await self.store.versions(figure, figure.version)
            if len(versions) != 1:
                raise ConflictError(*_CHANGED)
            # 让新案例从头开始。原来的参数、自由视角和进度由原版本或更改前快照保存。
            state = valid_state(spec, {"params": checked.params})
            updated, saved = figure.edit("repair" if checked.changes else "lesson", state,
                                         versions[0], replacement=spec)
            await self.store.update(updated, saved, previous_spec=figure.spec)
            return updated
        except RepositoryIntegrityError as error:
            raise ConflictError(*_CHANGED) from error
        finally:
            self.creating.discard(key)
