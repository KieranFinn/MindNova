"""图解的生成与补写。先把画面画出来存好，再逐步收讲解，后面的内容不会让画面作废。"""
from collections.abc import Awaitable, Callable
from contextlib import aclosing
from uuid import uuid4

from anyio import to_thread

from domain.casewalk import WalkError
from domain.evidence import content_revision
from domain.figure_blocks import ANSWER_SLOT
from domain.figure_review import outline
from domain.figure_specs import Spec
from domain.figures import Action, Anchor, Figure, valid_state
from domain.graphic_parts import PartLibrary
from domain.illustration_plan import IllustrationStore
from domain.message import LLMMessage
from domain.model_json import read_object
from domain.ports import GenerationRepository, LLMError, MessageRepository, NodeRepository
from services.answer_context import AnswerModel, Material, Source, generating, material_for, model_input
from services.diagram_bundle import drawing_request, evidence_of, separate, usable
from services.draw_prompt import EXPLAIN, PROBES
from services.drawing_stream import DrawingStream
from services.errors import AnalysisValidationError, ConflictError, InvalidReferenceError, NotFoundError
from services.figure_extras import with_probes
from services.figure_log import FigureLog, Note, cause
from services.figure_mend import Drawn, mend
from services.figure_story import Told, tell
from services.figure_words import BAD
from services.inference_timing import measure
from services.learning import Learning, lesson_input, view_info
from services.learning_prompt import PATHS_ONLY

_CHANGED = ("这条回答的图解或上下文已有变化，请重新读取后再试。", "illustration_changed")


def _refused(error: Exception, note: Note) -> AnalysisValidationError:
    """给人看能懂的原因，具体是哪条校验没过只记在本机。"""
    note.add(reason=cause(error))
    reason = str(error) if isinstance(error, WalkError) else "这次的画面没有写对，画不出来"
    return AnalysisValidationError(reason + "。原来的内容没有变化，可以再点一次。")


def _carry(spec: Spec, state: Spec) -> Spec:
    """换讲解时保留用户调好的参数和视角，对不上的进度不留。"""
    kept = {k: v for k, v in state.items() if k in ("view", "params", "series")}
    try:
        return valid_state(spec, kept)
    except BAD:
        return {}


class AnswerIllustrations:
    def __init__(self, store: IllustrationStore, nodes: NodeRepository, messages: MessageRepository,
                 generations: GenerationRepository, creating: set[tuple[str, str]], learning: Learning | None = None,
                 library: PartLibrary | None = None, log: FigureLog | None = None):
        self.store = store
        self.nodes = nodes
        self.messages = messages
        self.generations = generations
        self.creating = creating
        self.learning = learning
        self.library = library
        self.log = log or FigureLog(None)

    async def _source(self, src: Source, *, write: bool = False, existing: str | None = None,
                      check_busy: bool | None = None) -> Material:
        material = await material_for(src, self.nodes, self.messages, self.generations, _CHANGED,
                                      write=write, check_busy=bool(existing) if check_busy is None else check_busy)
        slots = await self.store.answer_slots(src.node_id, src.message_id)
        if (not existing and ANSWER_SLOT in slots) or (existing and existing not in slots.values()):
            raise ConflictError(*_CHANGED)
        return material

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

    async def _paint(self, messages: list[LLMMessage], parts: dict, count: int | None, model: AnswerModel, note: Note,
                     early: Callable[[Drawn], Awaitable[None]] | None = None) -> tuple[Drawn, object]:
        """边收边画。画面一收全就交给 early 保存，之后断线也不影响它。"""
        evidence, reader = evidence_of(messages), DrawingStream()
        drawn: Drawn | None = None
        ready: str | None = None

        def build(raw: dict | None) -> Drawn:
            if not raw:
                raise WalkError("模型返回的内容不完整")
            picture, _ = separate(raw)
            if count and isinstance(picture.get("logic"), dict):
                picture["logic"] = {**picture["logic"], "steps": count}
            return mend(picture, parts, evidence)

        async def show(text: str) -> None:
            nonlocal drawn
            try:
                drawn = await to_thread.run_sync(build, read_object(text))
            except BAD as error:
                note.add(early=cause(error))
                return
            note.mark("drawn")
            if early:
                await early(drawn)

        try:
            async with aclosing(model.chunks(messages)) as stream:
                async for chunk in stream:
                    note.mark("first")
                    if ready:
                        text, ready = ready, None
                        await show(text)
                    ready = reader.feed(chunk) or ready
        except LLMError as error:
            if not reader.done:
                raise
            note.add(broken=error.code)
        whole = read_object(reader.text)
        if not drawn:
            drawn = await to_thread.run_sync(build, whole or read_object(reader.drawing))
            note.mark("drawn")
        return drawn, separate(whole)[1] if whole else None

    async def create(self, source: Source, model: AnswerModel) -> Figure:
        with (generating(self.creating, source, "illustration_busy", _CHANGED),
              self.log.attempt("draw", model.profile.settings.model) as note):
            material = await self._source(source)
            usable(model)
            messages, parts, count = await drawing_request(material, model, self.library)
            saved: Figure | None = None

            async def insert(told: Told) -> Figure:
                if await self._source(source, write=True) != material:
                    raise ConflictError(*_CHANGED)
                figure = Figure(str(uuid4()), source.node_id, 1, 1, told.spec, {}, (Anchor(source.message_id, ANSWER_SLOT, 1),))
                await self.store.insert(figure)
                return figure

            async def early(drawn: Drawn) -> None:
                nonlocal saved
                if model.keep:
                    saved = await insert(await to_thread.run_sync(tell, drawn, None))
                    await model.keep(saved.id)

            try:
                with measure(source.node_id, source.message_id, "图解", profile=model.profile):
                    drawn, mel = await self._paint(messages, parts, count, model, note, early)
                told = await to_thread.run_sync(tell, drawn, mel)
            except (ConflictError, NotFoundError, InvalidReferenceError, AnalysisValidationError):
                raise
            except BAD as error:
                raise _refused(error, note) from error
            note.add(kind=drawn.spec["kind"], outcome=told.state, skipped=told.skipped, fixes=dict(drawn.fixes))
            if not saved:
                return await insert(told)
            return await self._explain(source, material, saved, told)

    async def _explain(self, source: Source, material: Material, saved: Figure, told: Told) -> Figure:
        """画面已经存好，这里只补讲解。期间图被改过参数就接着改后的状态写。"""
        if told.state == "none":
            return saved
        try:
            if await self._source(source, write=True, existing=saved.id, check_busy=False) != material:
                return saved
        except (ConflictError, NotFoundError):
            return saved
        now = await self.store.get(source.node_id, saved.id)
        if not now or now.version != saved.version:
            return now or saved
        figure = now.edit("lesson", _carry(told.spec, now.state), replacement=told.spec)
        await self.store.update(figure, "lesson")
        return figure

    async def _owned(self, node_id: str, region_id: str, figure_id: str, revision: int) -> tuple[Figure, Source]:
        figure = await self.existing(node_id, region_id, figure_id)
        answer = await self.messages.get_by_id(figure.anchors[0].message_id)
        if figure.revision != revision or not answer or answer.node_id != node_id:
            raise ConflictError(*_CHANGED)
        return figure, Source(node_id, region_id, answer.id, content_revision(answer.content))

    async def teach(self, node_id: str, region_id: str, figure_id: str, revision: int, model: AnswerModel, *,
                    part: str = "story") -> Figure:
        """补写讲解、重建成动态图或出预测题。写成了才替换，失败时原图不变。"""
        figure, source = await self._owned(node_id, region_id, figure_id, revision)
        with (generating(self.creating, source, "illustration_busy", _CHANGED),
              self.log.attempt(part, model.profile.settings.model) as note):
            material = await self._source(source, existing=figure.id)
            usable(model)
            action: Action = "repair" if part == "rebuild" else "lesson"
            try:
                label = {"rebuild": "重建图解", "probes": "预测题"}.get(part, "图解讲解")
                with measure(source.node_id, source.message_id, label, profile=model.profile):
                    if part == "rebuild":
                        spec = await self._rebuild(material, model, note)
                    else:
                        spec = await self._write(part, material, figure, model, note)
            except (ConflictError, NotFoundError, InvalidReferenceError, AnalysisValidationError):
                raise
            except BAD as error:
                raise _refused(error, note) from error
            now = await self.existing(node_id, region_id, figure.id)
            if now.revision != revision or await self._source(source, write=True, existing=figure.id) != material:
                raise ConflictError(*_CHANGED)
            state = {} if part == "rebuild" else _carry(spec, figure.state)
            result = figure.edit(action, state, replacement=spec)
            await self.store.update(result, action)
            return result

    async def _rebuild(self, material: Material, model: AnswerModel, note: Note) -> Spec:
        messages, parts, count = await drawing_request(material, model, self.library, rebuild=True)
        drawn, mel = await self._paint(messages, parts, count, model, note)
        if "logic" not in drawn.spec:
            raise WalkError("这部分内容没能写成可以运行的规则")
        told = await to_thread.run_sync(tell, drawn, mel)
        note.add(kind=drawn.spec["kind"], outcome=told.state, skipped=told.skipped, fixes=dict(drawn.fixes))
        return told.spec

    async def _write(self, part: str, material: Material, figure: Figure, model: AnswerModel, note: Note) -> Spec:
        probing = part == "probes"
        if probing and ("logic" not in figure.spec or "trace" in figure.spec["logic"] or not figure.spec.get("narration")):
            raise InvalidReferenceError("只有按规则运行的图才能出预测题。")
        prompt = PROBES if probing else EXPLAIN
        raw = await model.ask(model_input(material, model.profile, prompt, {"figure": outline(figure.spec)}))
        if probing:
            spec = await to_thread.run_sync(with_probes, figure.spec, raw)
            note.add(kind=figure.kind, outcome="complete")
            return spec
        told = await to_thread.run_sync(tell, Drawn(figure.spec), separate(raw)[1])
        if told.state == "none":
            raise WalkError("这次的讲解还是没写好")
        note.add(kind=figure.kind, outcome=told.state, skipped=told.skipped)
        return told.spec

    async def link(self, node_id: str, region_id: str, figure_id: str, revision: int, model: AnswerModel) -> Figure:
        """把这条回答已有的练习对到图上，图和题都不改。"""
        figure, source = await self._owned(node_id, region_id, figure_id, revision)
        with (generating(self.creating, source, "illustration_busy", _CHANGED),
              self.log.attempt("paths", model.profile.settings.model) as note):
            material = await self._source(source, existing=figure.id)
            usable(model)
            if figure.spec.get("logic") or not figure.spec.get("walk"):
                raise InvalidReferenceError("按规则运行的图和还没有讲解的图不能对练习题。")
            tasks = await self.learning.tasks(source) if self.learning else []
            views = await self.learning.views(node_id, source.message_id) if tasks else {}
            if not views:
                raise InvalidReferenceError("这条回答还没有练习。")
            messages = lesson_input(material, model.profile, PATHS_ONLY, {"views": view_info(views)}, tasks)
            with measure(node_id, source.message_id, "关联练习", profile=model.profile):
                raw = await model.ask(messages, "练习对应")
            routes = raw.get("routes")
            plan = await self.learning.prepare(source, views, {}, tasks, routes if isinstance(routes, list) else [])
            if not plan.links:
                raise AnalysisValidationError("没有题目能准确对到这张图上，图和练习都没有变化。")
            if await self._source(source, write=True, existing=figure.id) != material:
                raise ConflictError(*_CHANGED)
            await self.learning.unchanged(source, views)
            await self.learning.store(plan)
            note.add(kind=figure.kind, outcome="complete", linked=len(plan.links))
            return await self.existing(node_id, region_id, figure_id)
