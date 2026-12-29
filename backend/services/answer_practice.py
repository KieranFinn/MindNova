"""练习绑定所点回答。新增题库和续题走可取消的模型请求，作答只提交一次本地事务。"""
import json
from dataclasses import dataclass, replace
from uuid import uuid4

from anyio import fail_after, to_thread

from domain.message import LLMMessage

from domain.evidence import content_revision
from domain.node import Node
from domain.ports import GenerationRepository, LLMError, MessageRepository, NodeRepository, RepositoryIntegrityError, UnitOfWork
from domain.practice import INITIAL, MAX_ITEMS, Entry, Practice, PracticeStore, build_deck
from domain.practice_case import Case, Task, coverage
from domain.practice_coach import arrange, request_for, targets
from domain.practice_queue import Move, apply, can_extend, can_supply, extend
from domain.study import StudyStore
from services.answer_context import AnswerModel, Material, Source, generating, material_for, model_input, shorten
from services.answer_illustration import companion_input, companion_specs
from services.embedded_intent import EmbeddedIntent
from services.errors import AnalysisValidationError, ConflictError, InvalidReferenceError, NotFoundError, assert_unlocked
from services.inference_timing import measure
from services.learning import Learning, Prepared, lesson_input, related, view_info
from services.learning_prompt import DECK_WITH_VIEWS, PATHS_ONLY, REFILL_WITH_VIEWS
from services.practice_activity import fact, record_move, record_view
from services.practice_prompt import practice_prompt
from services.tokens import CharTokenEstimator
from services.scene_prompt import CASE_PROMPT

_CHANGED = ("原回答或练习已更新，请重新读取。", "practice_changed")


@dataclass(frozen=True)
class Refill:
    count: int
    revision: int
    automatic: bool
    lead: int | None = None
    batch: int | None = None
    coached: bool = False

    def allowed(self, row: Practice) -> bool:
        if len(row.items) != self.count:
            return False
        if self.lead is not None:
            return (self.automatic and self.revision == row.revision and self.batch is not None
                    and 2 <= self.batch <= INITIAL and can_supply(row, self.lead))
        return (self.batch is None and not self.coached and row.revision >= self.revision
                and can_extend(row, automatic=self.automatic))


class AnswerPractice:
    def __init__(self, store: PracticeStore, nodes: NodeRepository, messages: MessageRepository,
                 generations: GenerationRepository, uow: UnitOfWork, creating: set[tuple[str, str]],
                 learning: Learning, study: StudyStore):
        self.learning, self.study = learning, study
        self.store, self.nodes, self.messages = store, nodes, messages
        self.generations, self.uow, self.creating = generations, uow, creating

    async def _node(self, node_id: str, region_id: str, *, write: bool = False) -> Node:
        node = await self.nodes.get_by_id(node_id, for_update=write)
        if not node or node.region_id != region_id:
            raise NotFoundError("这段对话已经移走或删除。")
        if write:
            assert_unlocked(node)
        return node

    async def entries(self, node_id: str, region_id: str) -> list[Entry]:
        node = await self._node(node_id, region_id)
        entries = await self.store.entries(node_id)
        if (await self._node(node_id, region_id)).adoption_version != node.adoption_version:
            raise ConflictError(*_CHANGED)
        return entries

    async def read(self, node_id: str, region_id: str, key: str, *, write: bool = False) -> Practice:
        node = await self._node(node_id, region_id, write=write)
        row = await self.store.get(node_id, key)
        if not row:
            raise NotFoundError("找不到这组练习。")
        answer = await self.messages.get_by_id(row.message_id)
        if (not answer or answer.node_id != node_id or answer.role != "assistant" or answer.status != "completed"
                or content_revision(answer.content) != row.source_revision):
            raise ConflictError(*_CHANGED)
        if not write and (await self._node(node_id, region_id)).adoption_version != node.adoption_version:
            raise ConflictError(*_CHANGED)
        return row

    async def coach(self, node_id: str, region_id: str, key: str, revision: int, local: EmbeddedIntent | None,
                    local_revision: str | None, memory_gb: int, idle_seconds: int, *, api: AnswerModel | None = None) -> bool:
        row = await self.read(node_id, region_id, key)
        if (row.legacy or row.revision != revision or len(row.rounds) != 1 or not row.cursor
                or row.order[row.cursor-1] in row.disputed or row.advice and row.advice[0] == row.cursor):
            return False
        recent = await self.store.recent(node_id, row.message_id, row.source_revision, limit=1)
        if not recent or recent[0].id != key:
            return False
        # 在等待推理期间不持有任何事务。迟到的结果不得覆盖下一次提交或另一组题。
        await self.uow.rollback()
        if api:
            # 显式授权的接收方只能看到本题组的材料，每三题才允许一次。
            if row.cursor % 3 or any(q in row.disputed for q in row.order[max(0, row.cursor-3):row.cursor]):
                return False
            payload = request_for(row)(1)
            payload["system"] = "PRACTICE_COACH_JSON\n" + payload["system"]
            content = [LLMMessage(role=role, content=payload[role]) for role in ("system", "user")]
            if CharTokenEstimator().estimate_messages(content) > min(api.profile.input_budget or 4096, 4096):
                return False
            with measure(node_id, row.message_id, "练习分析", profile=api.profile), fail_after(30):
                plan = await api.ask(content, "练习分析")
            api.guard()
        elif local and local_revision:
            with measure(node_id, row.message_id, "练习分析", local=local):
                plan = await local.practice(request_for(row), local_revision, memory_gb, idle_seconds)
        else:
            return False
        current = await self.read(node_id, region_id, key, write=True)
        recent = await self.store.recent(node_id, row.message_id, row.source_revision, limit=1)
        if not recent or recent[0].id != key:
            return False
        if api:
            api.guard()
        else:
            local.check(local_revision)
        updated = arrange(row, current, plan)
        if updated == current or not await self.store.advance(current, updated):
            return False
        if not api:
            await self.uow.commit()
        return True

    async def create(self, source: Source, previous: str | None, model: AnswerModel,
                     refill: Refill | None = None) -> Practice:
        if model.profile.settings.provider == "fake" or not model.profile.settings.ready:
            raise InvalidReferenceError("生题需要已连接的聊天模型，请在设置中连接。")
        with generating(self.creating, source, "practice_busy", _CHANGED):
            return await self._generate(source, previous, model, refill)

    async def _generate(self, source: Source, previous: str | None, model: AnswerModel, refill: Refill | None) -> Practice:
        material = await material_for(source, self.nodes, self.messages, self.generations, _CHANGED)
        recent = await self.store.recent(source.node_id, source.message_id, source.revision)
        latest = recent[0] if recent else None
        if (latest.id if latest else None) != previous:
            raise ConflictError(*_CHANGED)
        if refill and (not latest or not refill.allowed(latest)):
            raise ConflictError(*_CHANGED)
        # 连续练习跨越存储片段时预建下一组。保留原组待答题及其历史。
        continuous = bool(refill and refill.lead is not None)
        rollover = continuous and len(latest.items) >= MAX_ITEMS-1
        base = latest if refill and not rollover else None
        batch = min(refill.batch, MAX_ITEMS-len(base.items)) if continuous and base else INITIAL if rollover else None
        avoid = tuple(item["prompt"] for row in recent for item in row.items)
        views = await self.learning.views(source.node_id, source.message_id)
        extra = {"avoid": [shorten(text, 108) for text in avoid]}
        # 同一回答的历史判据，不携带选项、作答顺序、成绩或题目编号。
        topics = list(dict.fromkeys(item["topic"] for row in recent
                                    for i, item in enumerate(row.items) if i not in row.disputed))
        if topics:
            extra["topics"] = topics[:16]
        prompt = practice_prompt(bool(refill), batch)
        if refill:
            extra["focus"] = targets(latest, refill.coached)
        if views:
            extra["views"] = view_info(views)
            prompt += REFILL_WITH_VIEWS if refill else DECK_WITH_VIEWS
        while True:
            try:
                messages = model_input(material, model.profile, prompt, extra, purpose="生题")
                break
            except InvalidReferenceError:
                if extra["avoid"]:
                    extra["avoid"] = extra["avoid"][:len(extra["avoid"])//2]
                elif "topics" in extra:
                    del extra["topics"]
                else:
                    raise
        with measure(source.node_id, source.message_id, "补题" if refill else "出题", profile=model.profile):
            raw = await model.ask(messages, "练习")
        practice_id = base.id if base else str(uuid4())
        offset = len(base.items) if base else 0
        if raw.get("insufficient") is True and not raw.get("items"):
            raise AnalysisValidationError("这轮材料暂时不足以设计新的独立练习。可先追问一个具体例子。")
        try:
            shown = json.loads(messages[1]["content"])["target"]["answer"]
            title, items = build_deck(raw, avoid, practice_id, offset=offset, answer_source=shown, batch=batch)
        except (ValueError, TypeError, RecursionError) as error:
            raise AnalysisValidationError("题目、选项或解析不完整，或与已有练习重复。这次没有替换任何内容。") from error
        if base:
            practice = extend(base, items)
        else:
            practice = Practice(practice_id, source.node_id, source.message_id, source.revision,
                                latest.number+1 if latest else 1, title, 1, items, [[]], 0, [list(range(len(items)))])
        tasks = [Task(practice, n) for n in range(offset, len(practice.items))]
        plan = Prepared([], [])
        if views:
            if material != await material_for(source, self.nodes, self.messages, self.generations, _CHANGED):
                raise ConflictError(*_CHANGED)
            await self.learning.unchanged(source, views)
            model.progress("paths")
            plan = await self._plan(source, material, model, tasks, views,
                                    None if refill else raw.get("companions"))
        current = await material_for(source, self.nodes, self.messages, self.generations, _CHANGED,
                                     write=True, check_busy=bool(refill))
        if material != current:
            raise ConflictError(*_CHANGED)
        active = await self.store.recent(source.node_id, source.message_id, source.revision, limit=1)
        if (active[0].id if active else None) != previous:
            raise ConflictError(*_CHANGED)
        await self.learning.unchanged(source, views)
        if refill:
            # 远程等待时可以继续答题。重读题库后仅追加，不能用请求发起时的旧游标覆盖。
            now = active[0]
            if (now.items != latest.items or now.disputed != latest.disputed
                    or len(now.rounds) != 1 or now.cursor < latest.cursor):
                raise ConflictError(*_CHANGED)
        if base:
            practice = extend(now, items)
            if continuous:
                practice = replace(practice, supplied_at=now.cursor)
            if not await self.store.advance(now, practice, append=True):
                raise ConflictError(*_CHANGED)
        else:
            await self.store.insert(practice)
        await self.learning.store(plan)
        summary = {"title": practice.title, "count": len(items), "added": bool(base),
                   "linked": len({item.question for item in plan.links})}
        await fact(self.study, source.region_id, practice, "practice.created", summary,
                   f"{practice.id}:items:{offset}", actor="model")
        return practice

    async def _plan(self, source: Source, material: Material, model: AnswerModel, tasks: list[Task],
                    views: dict, companions: object) -> Prepared:
        routes, additions = [], {}
        try:
            others = await to_thread.run_sync(related, companions, material.answer, views,
                                              len(views), min(2, 5-len(views)))
            data = {"views": view_info(views)}
            script = PATHS_ONLY
            if others:
                more, data["companions"] = companion_input(others)
                script += "\n补充视角需要在 otherWalks 中给出完整独立案例，遵循以下步骤规范。\n" + CASE_PROMPT + more
            script_input = lesson_input(material, model.profile, script, data, tasks)
            with measure(source.node_id, source.message_id, "案例路径", profile=model.profile):
                result = await model.ask(script_input, "案例路径")
            additions = await to_thread.run_sync(companion_specs, others, result.get("otherWalks"))
            routes = result.get("routes", [])
        except (AnalysisValidationError, InvalidReferenceError, LLMError):
            # 第二阶段无权改题。个别案例缺失时保留已验证的文字对照，不自动重发。
            pass
        return await self.learning.prepare(source, views, additions, tasks, routes)

    async def paths(self, node_id: str, region_id: str, key: str) -> list[Case]:
        row = await self.read(node_id, region_id, key)
        links = await self.learning.available(row)
        await self._node(node_id, region_id)
        return links

    async def coverage(self, node_id: str, region_id: str, key: str) -> list[dict]:
        # 用户展开后，每页只读取三组，复用同一次框架快照和正式路径校验。
        source = await self.read(node_id, region_id, key)
        batches = await self.store.recent(node_id, source.message_id, source.source_revision, limit=3, at=source.number)
        frames = {v.id:v for v in (await self.learning.views(node_id, source.message_id)).values()}
        pages = [coverage(batch, await self.learning.available(batch, frames)) for batch in batches]
        await self._node(node_id, region_id)
        return pages

    async def position(self, node_id: str, region_id: str, practice_id: str, case_id: str,
                       revision: int, state: dict) -> int:
        row = await self.read(node_id, region_id, practice_id, write=True)
        result = await self.learning.save(row, case_id, revision, state)
        await self.uow.commit()
        return result

    async def viewed(self, node_id: str, region_id: str, practice_id: str, case_id: str, attempt: int,
                     number: int, step: int, request_id: str) -> None:
        row = await self.read(node_id, region_id, practice_id, write=True)
        try:
            await record_view(self.study, region_id, row, self.learning, case_id, attempt, number, step, request_id)
            await self.uow.commit()
        except RepositoryIntegrityError as error:
            raise ConflictError(*_CHANGED) from error

    async def save(self, node_id: str, region_id: str, key: str, action: Move) -> Practice:
        row = await self.read(node_id, region_id, key, write=True)
        if row.revision == action.revision + 1 and row.receipt == action.receipt:
            return row
        if row.revision != action.revision:
            raise ConflictError(*_CHANGED)
        try:
            next_row = apply(row, action)
            if not await self.store.advance(row, next_row):
                raise ConflictError(*_CHANGED)
            await record_move(self.study, region_id, row, next_row, action, self.learning)
            await self.uow.commit()
            return next_row
        except RepositoryIntegrityError as error:
            raise ConflictError(*_CHANGED) from error
