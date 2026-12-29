"""同一条回答只生成一次。按原分支和所点回答截断材料，场景、锚点、调用回执原子保存。"""
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import uuid4

from anyio import to_thread

from domain.evidence import content_revision
from domain.figure_blocks import ANSWER_SLOT
from domain.casewalk import WalkError, check_scene_steps, normalize_walk
from domain.figure_review import Reviewed, initial, review
from domain.figure_specs import MAX_SPEC_BYTES, Spec
from domain.figures import Anchor, Figure, valid_state
from domain.illustration_plan import IllustrationStore
from domain.message import LLMMessage
from domain.practice_case import catalog
from domain.ports import GenerationRepository, MessageRepository, NodeRepository
from services.answer_context import AnswerModel, Material, Source, generating, material_for
from services.errors import AnalysisValidationError, ConflictError, InvalidReferenceError, NotFoundError
from services.inference_timing import measure
from services.learning import Learning, LessonResult, related
from services.diagram_bundle import prepare_diagram, separate
from services.diagram_names import bind_names
from services.trace_prompt import trace_steps
from services.drafts import Drafts
from services.mel_repair import ReasonIssue, ReasonRepair, prepare_reasons
from services.rule_repair import RuleRepair, draft_id
from domain.graphic_parts import PartLibrary, expand_parts
from domain.machine import MachineBlocked, execute, make_walk, narration
from services.learning_prompt import MORE_WALKS
from services.scene_prompt import (
    DATA_CASE, DECISION_CASE, GRAPH_CASE, SCENE_CASE,
)

_CHANGED = ("这条回答的图解或上下文已有变化，请重新读取后再试。", "illustration_changed")


def _evidence(messages: list[LLMMessage]) -> str:
    # 只用真正发送的原始问答核实数值，排除附加图形中的下标、参数和机器字段。
    data = json.loads(messages[1]["content"])
    return "\n".join(text for turn in [*data["history"], data["target"]] for text in turn.values())


def _attach(verified: Reviewed, result: Spec) -> Spec:
    # 只信任审图阶段通过校验的结构、原始参数和本地差异。讲解字段无权修改它们。
    result = prepare_reasons(verified.spec, result)
    if "logic" in verified.spec:
        from domain.probes import verify_inputs, check_claims
        story = narration(verified.spec, result)
        verify_inputs(verified.spec, story)
        defaults = {c["key"]: c["initial"] for c in verified.spec["controls"]}
        walk = make_walk(verified.spec, story, verified.review, defaults)
        # 独立改变各输入的边界，筛除只在初值成立的分支、越界读写和不终止的路径。
        for c in verified.spec["controls"]:
            for value in (c["min"], c["max"]):
                if value == c["initial"]:
                    continue
                try:
                    inputs = {**defaults, c["key"]: value}
                    if verified.spec["kind"] == "flow":
                        make_walk(verified.spec, story, verified.review, inputs)
                    else:
                        # 模板和焦点已经逐条核过，边界只检查能否执行，省去重复拼接讲解。
                        check_claims(story, execute(verified.spec["logic"], inputs))
                except MachineBlocked as error:
                    raise WalkError(f"变更输入后，{error}") from error
                except (ValueError, ArithmeticError, KeyError, IndexError) as error:
                    if str(error).startswith("讲解"):
                        raise WalkError("变更输入后，" + str(error)) from error
                    raise WalkError("变更输入后，运行规则或讲解无法走到有效终点") from error
        spec = {**verified.spec, "narration": story, "walk": walk}
        if len(json.dumps(spec, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()) > MAX_SPEC_BYTES:
            raise WalkError("动态讲解超出大小限制")
        return spec
    raw = {k: result.get(k) for k in ("given", "aim", "steps")}
    raw.update(review=verified.review, changes=verified.changes, baseline=verified.params, decisions=verified.decisions)
    walk = normalize_walk(verified.spec, raw)
    check_scene_steps(verified.spec, walk)
    spec = {**verified.spec, "walk": walk}
    if len(json.dumps(spec, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()) > MAX_SPEC_BYTES:
        raise WalkError("图解与讲解合计超出大小限制")
    return spec


def _assemble(result: Spec, evidence: str, previous: Figure | None, rebuild: bool, parts: dict,
              need_logic: bool = False, iterations: int | None = None) -> tuple[Reviewed, LessonResult]:
    raw, mel = separate(result)
    more = raw.pop("companions", [])
    routes = raw.pop("routes", [])
    if previous is None or rebuild:
        raw, mel = bind_names(raw, mel)
        if need_logic and not raw.get("logic"):
            raise WalkError("这次需要逐步计算，模型只返回了固定演示，无法随输入重算")
        if iterations and isinstance(raw.get("logic"), dict) and "trace" in raw["logic"]:
            raw["logic"] = {**raw["logic"], "steps":iterations}
        checked = initial(expand_parts(raw, parts), evidence)
        if rebuild and not checked.spec.get("logic"):
            raise WalkError("模型未能将此内容转换成可运行的规则")
    else:
        checked = review(previous.spec, previous.state, raw, evidence)
    main = _attach(checked, mel)
    # 保留补图原始位置，忽略无效的辅助视角时不能把题目路径错接到另一张图。
    auxiliaries, lessons = [], []
    for number, item in enumerate(more[:4] if isinstance(more, list) else [], 1):
        try:
            drawing, story = bind_names(*separate(item))
            drawing = expand_parts(drawing, parts)
        except (TypeError, ValueError, KeyError, IndexError, ArithmeticError, RecursionError):
            drawing, story = None, None
        auxiliaries.append(drawing)
        if story:
            lessons.append({**story, "view": number})
    others = related(auxiliaries, evidence, {}, 1, 4)
    return checked, LessonResult(main, routes if isinstance(routes, list) else [], companion_specs(others, lessons))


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


def _diagnosis(error: Exception):
    # 仅存本地检查器给出的字段和错误类型，不保存模型原文、问题或内部异常。
    import re
    if isinstance(error, ReasonIssue):
        failure = MachineBlocked("validation", str(error), {}, {}, [], {}, stage=error.stage)
        failure.details["fields"] = [{"position": i+1, "field": "why", "reason": why}
                                     for i, why in error.issues.items()]
        return failure
    where = "bundle"
    frame = error.__traceback__
    stages = {"separate":"bundle", "initial":"mgl", "review":"mgl", "normalize_scene":"scene",
              "_control":"controls", "_shape":"objects", "_check_motion":"motion", "narration":"mel",
              "_attach":"mel", "_compile":"formula", "questions":"mel.predictions", "measure":"logic.probes",
              "check_geometry":"logic.probes", "check_claims":"mel.rules"}
    while frame:
        where = stages.get(frame.tb_frame.f_code.co_name, where)
        frame = frame.tb_next
    reason = str(error)
    if reason.startswith("objects["):
        where = "objects"
    if type(error) not in (ValueError, WalkError) or not re.fullmatch(r"[一-鿿，。 、·（）A-Za-z0-9_.：\[\]-]{1,110}", reason):
        reason = "字段类型、引用或计算结果无效"
    return MachineBlocked("validation", reason, {}, {}, [], {}, stage=where)


def _invalid(error: Exception) -> AnalysisValidationError:
    safe = ("模型返回了静态结构", "模型没有把", "调节器没有", "当前模型没有", "图表数值无法", "讲解", "数列", "在步数限制", "超过图解", "缺少停止", "当前状态")
    reason = str(error) if isinstance(error, WalkError) or str(error).startswith(safe) else "图解结构、数据或运动公式未通过校验"
    if reason == "图解结构、数据或运动公式未通过校验":
        failure = error if isinstance(error, MachineBlocked) else _diagnosis(error)
        reason = "图解校验未通过（" + failure.details["stage"] + "）· " + str(failure)
    return AnalysisValidationError(reason + "。本次未改变原图或回答。")


def _save_blocked(path: Path, failure: MachineBlocked) -> None:
    """只替换最后一份本机诊断。不能让诊断写入错误覆盖原始错误。"""
    try:
        with NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as out:
            temp = Path(out.name)
            try:
                json.dump(failure.details, out, ensure_ascii=False, allow_nan=False)
                out.close()
                temp.replace(path)
            finally:
                temp.unlink(missing_ok=True)
    except (OSError, TypeError, ValueError):
        pass


class AnswerIllustrations:
    def __init__(self, store: IllustrationStore, nodes: NodeRepository, messages: MessageRepository,
                 generations: GenerationRepository, creating: set[tuple[str, str]], learning: Learning | None = None,
                 library: PartLibrary | None = None, failure_path: Path | None = None,
                 repairs: Drafts[RuleRepair | ReasonRepair] | None = None):
        self.store = store
        self.nodes = nodes
        self.messages = messages
        self.generations = generations
        self.creating = creating
        self.learning = learning
        self.library = library
        self.failure_path = failure_path
        self.repairs = repairs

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
                    model: AnswerModel, *, rebuild: bool = False) -> Figure:
        """同一次请求审图、修图和编排案例。分层核对后一次性提交，失败时保留旧图。"""
        figure = await self.existing(node_id, region_id, figure_id)
        if figure.revision != revision:
            raise ConflictError(*_CHANGED)
        answer = await self.messages.get_by_id(figure.anchors[0].message_id)
        if not answer or answer.node_id != node_id:
            raise ConflictError(*_CHANGED)
        src = Source(node_id, region_id, answer.id, content_revision(answer.content))
        return await self._produce(src, model, figure, rebuild=rebuild)

    async def _produce(self, source: Source, model: AnswerModel,
                       previous: Figure | None = None, *, rebuild: bool = False) -> Figure:
        """新图和重讲共用材料核对、讲解与案例联动。只有重讲会替换既有图，失败不改变现场。"""
        with generating(self.creating, source, "illustration_busy", _CHANGED):
            key = previous.id if previous else None
            material = await self._source(source, existing=key)
            repair = raw = retry_key = None
            try:
                tasks = await self.learning.tasks(source) if self.learning else []
                messages, parts, need_logic = await prepare_diagram(material, model, previous, tasks, rebuild, self.library)
                if self.repairs and (not previous or rebuild):
                    retry_key = draft_id(source, material, model, messages, previous)
                    try:
                        # 仅在用户再次发起请求时取一次。补丁失败也不在同一请求内回退到整图生成。
                        with self.repairs.using(source.region_id, retry_key) as saved:
                            if saved.request_id == model.request_id:
                                raise AnalysisValidationError("上次生成未完成。请重新点击图解以修复未通过的部分。")
                            repair = saved
                    except ConflictError as error:
                        if error.code != "draft_expired":
                            raise
                label = "修正图解" if repair else "图解与讲解" if not previous or rebuild else "图解讲解"
                with measure(source.node_id, source.message_id, label, profile=model.profile):
                    reply = await model.ask(repair.messages if repair else messages)
                model.progress("explaining")
                raw = repair.apply(reply) if repair else reply
                checked, result = await to_thread.run_sync(_assemble, raw, _evidence(messages), previous,
                                                            rebuild, parts, need_logic,
                                                            trace_steps(material.question) if need_logic else None)
                if previous:
                    now = await self.existing(source.node_id, source.region_id, previous.id)
                    if now.revision != previous.revision:
                        raise ConflictError(*_CHANGED)
            except (ConflictError, NotFoundError, InvalidReferenceError, AnalysisValidationError):
                raise
            except (ValueError, TypeError, ArithmeticError, RecursionError, KeyError, IndexError) as error:
                failure = error if isinstance(error, MachineBlocked) else error.__cause__
                if not isinstance(failure, MachineBlocked):
                    failure = _diagnosis(error)
                if self.failure_path:
                    await to_thread.run_sync(_save_blocked, self.failure_path, failure)
                if self.repairs and retry_key and raw and not repair:
                    draft = (ReasonRepair.prepare(raw, error, model) if isinstance(error, ReasonIssue)
                             else RuleRepair.prepare(raw, failure, model))
                    if draft:
                        self.repairs.keep(source.region_id, retry_key, draft)
                        hint = "重建动态图解" if rebuild else "图解"
                        action = "只补讲解理由" if isinstance(draft, ReasonRepair) else "只修规则"
                        raise AnalysisValidationError(
                            f"{failure}。原图和回答已保留。15 分钟内再次点「{hint}」可{action}，会调用一次模型。"
                        ) from error
                raise _invalid(error) from error

            if previous:
                state = valid_state(result.spec, {"params": checked.params})
                action = "repair" if checked.changes or rebuild else "lesson"
                figure = previous.edit(action, state, replacement=result.spec)
            else:
                origin = Anchor(source.message_id, ANSWER_SLOT, 1)
                figure = Figure(str(uuid4()), source.node_id, 1, 1, result.spec, {}, (origin,))

            plan = None
            if self.learning:
                plan = await self.learning.prepare(source, {0: figure}, result.companions, tasks, result.routes)
            if await self._source(source, write=True, existing=key) != material:
                raise ConflictError(*_CHANGED)
            if previous:
                await self.store.update(figure, action)
            else:
                await self.store.insert(figure)
            if self.learning and plan:
                await self.learning.store(plan)
            return figure
