"""同一条回答只生成一次。按原分支和所点回答截断材料，场景、锚点、调用回执原子保存。"""
import json
from dataclasses import replace
from uuid import uuid4

from anyio import to_thread

from domain.evidence import content_revision
from domain.figure_blocks import ANSWER_SLOT
from domain.casewalk import WalkError, check_scene_steps, normalize_walk
from domain.figure_review import Reviewed, connections, initial, issues, original_decisions, outline, parameters, review
from domain.figure_specs import MAX_SPEC_BYTES, Spec
from domain.figures import Anchor, Figure, valid_state
from domain.illustration_plan import IllustrationStore
from domain.message import LLMMessage
from domain.practice_case import Task, catalog
from domain.ports import GenerationRepository, MessageRepository, NodeRepository
from services.answer_context import AnswerModel, Material, Source, generating, material_for
from services.errors import AnalysisValidationError, ConflictError, InvalidReferenceError, NotFoundError
from services.learning import Learning, LessonResult, lesson_input, related
from services.learning_prompt import FRAME_PLAN, MORE_WALKS
from services.scene_prompt import (
    CASE_PROMPT, DATA_CASE, DECISION_CASE, GRAPH_CASE, REVIEW_PROMPT, SCENE_CASE, SCENE_PROMPT,
)

_CHANGED = ("这条回答的图解或上下文已有变化，请重新读取后再试。", "illustration_changed")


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


async def _review(material: Material, model: AnswerModel, figure: Figure | None,
                  tasks: list[Task]) -> tuple[Reviewed, dict[int, Reviewed]]:
    if model.profile.settings.provider == "fake" or not model.profile.settings.ready:
        raise InvalidReferenceError("图解需要已连接的聊天模型。可以在「设置」里配置当前对话。")
    if figure is None:
        messages = lesson_input(material, model.profile, SCENE_PROMPT + FRAME_PLAN, {}, tasks, paths=False)
        result = await model.ask(messages)
        others = result.pop("companions", [])
        evidence = _evidence(messages)
        main = await to_thread.run_sync(initial, result, evidence)
        companions = await to_thread.run_sync(related, others, evidence, {}, 1, 4)
        return main, companions
    spec = figure.spec
    extra = {"figure": outline(spec), "flags": issues(spec), "current": parameters(spec, figure.state)}
    if choices := original_decisions(spec):
        extra["decisions"] = choices
    if spec.get("lesson"):
        extra["previous"] = [{k: row[k] for k in ("focus", "choices", "next", "at", "title") if k in row}
                             for row in spec["lesson"]]
    prompt = REVIEW_PROMPT
    if tasks:
        prompt += ("\n对照 exercises 中的各题和解析核对原图的适用范围。同一机制尽量用共有的节点和分支。"
                   "若需要不同的观察角度，可在顶层额外返回 companions 数组，最多四项，每项为一张独立二维"
                   "图的 kind、title、goal、guide、nodes、edges 和 review。未能可靠补充时省略。")
    messages = lesson_input(material, model.profile, prompt, extra, tasks, paths=False)
    result = await model.ask(messages)
    evidence = _evidence(messages)
    more = result.pop("companions", []) if tasks else []
    checked = await to_thread.run_sync(review, spec, figure.state, result, evidence)
    companions = await to_thread.run_sync(related, more, evidence, {}, 1, 4) if more else {}
    return checked, companions


def companion_input(others: dict[int, Reviewed]) -> tuple[str, list[dict]]:
    kinds = {v.spec["kind"] for v in others.values()}
    descriptions = [{**catalog(v.spec, v.params, n), "review": v.review, "decisions": v.decisions}
                    for n, v in others.items()]
    extra = MORE_WALKS + (DECISION_CASE if any(v.decisions for v in others.values()) else "")
    if kinds - {"chart", "scene"}:
        extra += GRAPH_CASE
    if "scene" in kinds:
        extra += SCENE_CASE
    if "chart" in kinds:
        extra += DATA_CASE
    return extra, descriptions


def companion_specs(others: dict[int, Reviewed], raw: object) -> dict[int, dict]:
    specs = {}
    if isinstance(raw, list):
        for item in raw[:4]:
            key = item.get("view") if isinstance(item, dict) else None
            if type(key) is int and key in others:
                try:
                    specs[key] = _attach(others[key], item)
                except (ValueError, TypeError, KeyError, ArithmeticError, RecursionError, IndexError):
                    continue
    return specs


async def _explain(material: Material, model: AnswerModel, checked: Reviewed,
                   others: dict[int, Reviewed], tasks: list[Task]) -> LessonResult:
    prompt, extra = _briefing(checked)
    if tasks:
        extra["view"] = 0
        prompt += "\n主图 figure 的 view 固定为 0。先在顶层写完整 given、aim、steps，再写补充视角及各题的路径。"
    if others:
        more, extra["companions"] = companion_input(others)
        prompt += more
    messages = lesson_input(material, model.profile, prompt, extra, tasks)
    result = await model.ask(messages)
    main = await to_thread.run_sync(_attach, checked, result)
    companions = await to_thread.run_sync(companion_specs, others, result.get("otherWalks"))
    return LessonResult(main, result.get("routes", []), companions)


def _invalid(error: Exception) -> AnalysisValidationError:
    safe = ("模型返回了静态结构", "模型没有把", "调节器没有", "当前模型没有", "图表数值无法")
    reason = str(error) if isinstance(error, WalkError) or str(error).startswith(safe) else "图解结构、数据或运动公式未通过校验"
    return AnalysisValidationError(reason + "。本次未改变原图或回答。")


class AnswerIllustrations:
    def __init__(self, store: IllustrationStore, nodes: NodeRepository, messages: MessageRepository,
                 generations: GenerationRepository, creating: set[tuple[str, str]], learning: Learning | None = None):
        self.store = store
        self.nodes = nodes
        self.messages = messages
        self.generations = generations
        self.creating = creating
        self.learning = learning

    async def _source(self, src: Source, *, write: bool = False, existing: str | None = None) -> Material:
        material = await material_for(src, self.nodes, self.messages, self.generations, _CHANGED,
                                      write=write, check_busy=bool(existing))
        slots = await self.store.answer_slots(src.node_id, src.message_id)
        if (not existing and ANSWER_SLOT in slots) or (existing and existing not in slots.values()):
            raise ConflictError(*_CHANGED)
        return material

    async def create(self, source: Source, model: AnswerModel) -> Figure:
        return await self._produce(source, model)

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
                    model: AnswerModel) -> Figure:
        """先审图、修图，再从校验后的唯一版本写案例。最后一次性提交，失败时保留旧图。"""
        figure = await self.existing(node_id, region_id, figure_id)
        if figure.revision != revision:
            raise ConflictError(*_CHANGED)
        answer = await self.messages.get_by_id(figure.anchors[0].message_id)
        if not answer or answer.node_id != node_id:
            raise ConflictError(*_CHANGED)
        src = Source(node_id, region_id, answer.id, content_revision(answer.content))
        return await self._produce(src, model, figure)

    async def _produce(self, source: Source, model: AnswerModel,
                       previous: Figure | None = None) -> Figure:
        """新图和重讲共用材料核对、讲解与案例联动。只有重讲会替换既有图并存档旧状态。"""
        with generating(self.creating, source, "illustration_busy", _CHANGED):
            key = previous.id if previous else None
            material = await self._source(source, existing=key)
            try:
                tasks = await self.learning.tasks(source) if self.learning else []
                checked, companions = await _review(material, model, previous, tasks)
                # 第二次计费前重新核对材料与图，不持有写锁等待模型响应。
                if previous:
                    now = await self.existing(source.node_id, source.region_id, previous.id)
                    if now.revision != previous.revision:
                        raise ConflictError(*_CHANGED)
                if await self._source(source, existing=key) != material:
                    raise ConflictError(*_CHANGED)
                model.progress("corrected" if previous and checked.changes else "explaining")
                result = await _explain(material, model, checked, companions, tasks)
            except (ConflictError, NotFoundError, InvalidReferenceError, AnalysisValidationError):
                raise
            except (ValueError, TypeError, ArithmeticError, RecursionError, KeyError, IndexError) as error:
                raise _invalid(error) from error

            if previous:
                state = valid_state(result.spec, {"params": checked.params})
                figure = replace(previous, spec=result.spec, state=state)
            else:
                origin = Anchor(source.message_id, ANSWER_SLOT, 1)
                figure = Figure(str(uuid4()), source.node_id, 1, 1, result.spec, {}, (origin,))

            plan = None
            if self.learning:
                plan = await self.learning.prepare(source, {0: figure}, result.companions, tasks, result.routes)
            if await self._source(source, write=True, existing=key) != material:
                raise ConflictError(*_CHANGED)
            if previous:
                versions = await self.store.versions(previous, previous.version)
                if len(versions) != 1:
                    raise ConflictError(*_CHANGED)
                figure, saved = previous.edit("repair" if checked.changes else "lesson", figure.state,
                                              versions[0], replacement=result.spec)
                await self.store.update(figure, saved, previous_spec=previous.spec)
            else:
                await self.store.insert(figure)
            if self.learning and plan:
                await self.learning.store(plan)
            return figure
