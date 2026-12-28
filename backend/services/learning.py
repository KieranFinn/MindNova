"""同一问答下的图、题和可复用案例。模型只接触本次编号，所有持久化关联由本机核对。"""
import json
from dataclasses import dataclass, replace
from uuid import uuid4

from anyio import to_thread

from domain.casewalk import normalize_walk
from domain.experiment import checkpoint
from domain.study import StudyStore
from domain.ports import NodeRepository
from domain.figure_blocks import ANSWER_SLOT, LAST_ANSWER_SLOT
from domain.figure_review import Reviewed, initial, parameters, review
from domain.figures import Anchor, Figure, valid_state
from domain.illustration_plan import IllustrationStore
from domain.model_profiles import ModelProfile
from domain.practice import Practice, PracticeStore
from domain.practice_case import Case, CaseStore, Task, catalog, link_cases
from services.answer_context import Material, Source, model_input
from services.errors import ConflictError, InvalidReferenceError
from services.learning_prompt import PATHS
from services.tokens import CharTokenEstimator

_BAD = (ValueError, KeyError, IndexError, TypeError, ArithmeticError, RecursionError)
_CHANGED = ("关联图解或题目已有变化，请重新读取。", "practice_changed")


@dataclass(frozen=True)
class LessonResult:
    spec: dict
    routes: list
    companions: dict[int, dict]


@dataclass(frozen=True)
class Prepared:
    additions: list[Figure]
    links: list[Case]


def view_info(views: dict[int, Figure]) -> list[dict]:
    return [catalog(f.spec, parameters(f.spec, f.state), key) for key, f in views.items()]


def related(raw: object, evidence: str, views: dict[int, Figure], start: int, room: int) -> dict[int, Reviewed]:
    """只添加单独核验且含义不同的视角。修订作为相关视角保留，原图与历史版本不被覆盖。"""
    if not isinstance(raw, list) or room < 1:
        return {}
    result: dict[int, Reviewed] = {}
    for i, candidate in enumerate(raw[:room]):
        if not isinstance(candidate, dict):
            continue
        try:
            if "basedOn" in candidate:
                if type(candidate["basedOn"]) is not int:
                    continue
                base = views[candidate["basedOn"]]
                checked = review(base.spec, base.state, {**candidate, "status":"fix"}, evidence)
            else:
                checked = initial(candidate, evidence)
            title = checked.spec.get("title")
            if not title or any(title == other.spec.get("title") for other in result.values()):
                continue
            result[start + i] = checked
        except _BAD:
            continue
    return result


def lesson_input(material: Material, profile: ModelProfile, prompt: str, extra: dict, tasks: list[Task],
                 *, paths: bool = True):
    """先保留全部题解，再仅保留题干和选项。过长时从最近组起取已核实能送达的部分。"""
    if not tasks:
        return model_input(material, profile, prompt, extra)
    instruction = prompt + PATHS if paths else prompt
    # 长历史中不要把数百题反复交给上下文压缩器。先按同一估算器计算可容纳题数上界。
    estimator = CharTokenEstimator()

    def cost(value: dict) -> int:
        return estimator.estimate(json.dumps(value, ensure_ascii=False, separators=(",", ":")))

    ceiling = min(16000, profile.input_budget or 16000) - estimator.estimate(instruction) - cost(extra)
    for compact in (False, True):
        remaining, problems = ceiling, []
        for i, task in enumerate(tasks, 1):
            problem = task.brief(i, compact)
            remaining -= cost(problem)
            if remaining < 0:
                break
            problems.append(problem)
        if not compact and len(problems) != len(tasks):
            continue
        while problems:
            try:
                payload = model_input(material, profile, instruction, {**extra, "exercises": problems})
            except InvalidReferenceError:
                if not compact:
                    break
                del problems[-max(1, len(problems)//4):]
                continue
            if paths:
                # 路径只能引用本次真正送达的题目，不能让模型猜中被预算截掉的编号。
                del tasks[len(problems):]
            return payload
    if paths and "figure" not in extra:
        # 纯配题路径没有输入时由上层保留文字解析，不发起多余的第二次请求。
        raise InvalidReferenceError("聊天模型的输入预算不足以同时容纳练习和框架。")
    # 仍可按问答单独绘图。未携带的题目留在本机，关联清单按实际可用路径标示。
    if paths:
        tasks.clear()
    return model_input(material, profile, prompt, extra)


def intended(view: Figure, practice: Practice) -> bool:
    return view.node_id == practice.node_id and any(a.message_id == practice.message_id for a in view.anchors)


def _stamp(views: dict[int, Figure]) -> list[tuple]:
    return [(n, v.id, v.framework, parameters(v.spec, v.state)) for n, v in views.items()]


def option_targets(item: dict, link: Case, length: int) -> dict[str, int] | None:
    # 旧图以当时不变的选项下标存放。只在读边界转换，避免按文字猜测。
    if not isinstance(link.targets, dict):
        return None
    lookup = {key: o["id"] for i, o in enumerate(item["options"]) if i != item["correct"]
              for key in (o["id"], str(i))}
    if any(k not in lookup or type(v) is not int or not 0 <= v < length for k, v in link.targets.items()):
        return None
    targets = {lookup[key]: v for key, v in link.targets.items()}
    # 兼容旧下标，但同一选项不能因两种写法指向两步不同的判断。
    if any(targets[lookup[k]] != v for k, v in link.targets.items()):
        return None
    return targets


class Learning:
    def __init__(self, figures: IllustrationStore, practice: PracticeStore, cases: CaseStore,
                 study: StudyStore | None = None, nodes: NodeRepository | None = None):
        self.study, self.nodes = study, nodes
        self.figures, self.practice, self.cases = figures, practice, cases

    async def tasks(self, source: Source) -> list[Task]:
        batches = await self.practice.recent(source.node_id, source.message_id, source.revision, limit=30)
        return [Task(batch, i) for batch in batches for i in range(len(batch.items)) if i not in batch.disputed]

    async def views(self, node_id: str, message_id: str) -> dict[int, Figure]:
        slots = await self.figures.answer_slots(node_id, message_id)
        keys = sorted(slots, key=lambda k:(k < ANSWER_SLOT, k))
        found = {}
        for slot in keys:
            key = slots[slot]
            if key in found:
                continue
            view = await self.figures.get(node_id, key)
            if view and view.spec.get("walk") and any(a.message_id == message_id for a in view.anchors):
                found[key] = view
        return dict(enumerate(found.values()))

    async def unchanged(self, source: Source, before: dict[int, Figure]) -> None:
        if _stamp(before) != _stamp(await self.views(source.node_id, source.message_id)):
            raise ConflictError(*_CHANGED)

    async def prepare(self, source: Source, base: dict[int, Figure], companions: dict[int, dict],
                      tasks: list[Task], routes: list) -> Prepared:
        """先在写锁之外核对全部路径与三维可见性，再由调用方复核版本、整体入库。"""
        views = dict(base)
        additions: list[Figure] = []
        if companions:
            slots = await self.figures.answer_slots(source.node_id, source.message_id)
            free = [n for n in range(ANSWER_SLOT+1, LAST_ANSWER_SLOT+1) if n not in slots]
            known = {v.framework for v in views.values()}
            for number, spec in companions.items():
                if not free or not spec.get("walk"):
                    break
                state = {"params": spec["walk"]["baseline"]} if "baseline" in spec["walk"] else {}
                row = Figure(str(uuid4()), source.node_id, 1, 1, spec, state, (Anchor(source.message_id, free[0], 1),))
                if row.framework in known:
                    continue
                known.add(row.framework)
                views[number] = row
                free.pop(0)
                additions.append(row)
        links = await to_thread.run_sync(link_cases, views, tasks, routes) if tasks and routes else []
        return Prepared(additions, links)

    async def store(self, plan: Prepared) -> None:
        for row in plan.additions:
            await self.figures.insert(row)
        if plan.links:
            await self.cases.attach(plan.links)

    async def available(self, practice: Practice, views: dict[str, Figure] | None = None) -> list[Case]:
        rows = await self.cases.cases(practice)
        if not rows:
            return []
        if views is None:
            views = {row.id:row for row in (await self.views(practice.node_id, practice.message_id)).values()}
        return await to_thread.run_sync(self._available, practice, rows, views)

    @staticmethod
    def _available(practice: Practice, rows: list[Case], views: dict[str, Figure]) -> list[Case]:
        results = []
        for link in rows:
            figure = views.get(link.figure_id)
            if (not figure or not figure.spec.get("walk") or link.framework != figure.framework
                    or not intended(figure, practice) or link.practice_id != practice.id
                    or link.message_id != practice.message_id or link.node_id != practice.node_id):
                continue
            try:
                if type(link.question) is not int or not 0 <= link.question < len(practice.items):
                    continue
                walk = normalize_walk(figure.spec, link.walk)
                spec = {**figure.spec, "walk":walk}
                item = practice.items[link.question]
                targets = option_targets(item, link, len(walk["steps"]))
                if (targets is None or link.question in practice.disputed
                        or link.question_id and link.question_id != item["id"]):
                    continue
                if link.from_case and not any(parent.id == link.from_case and parent.question == link.question
                                              and parent.walk["steps"][-1]["result"] == walk["given"] for parent in results):
                    continue
                results.append(replace(link, walk=walk, state=valid_state(spec, link.state), targets=targets,
                                       question_id=item["id"]))
            except _BAD:
                continue
        return results

    async def resolve_case(self, practice: Practice, case_id: str) -> tuple[Case, Figure] | None:
        """回放、作答与进度保存共用校验。仅串联案例才需要读取同题的前置结果。"""
        rows = await self.cases.cases(practice, case_id)
        if len(rows) != 1 or rows[0].id != case_id:
            return None
        first = rows[0]
        if first.from_case:
            rows = [item for item in await self.cases.cases(practice) if item.question == first.question]
        frames = {}
        for key in dict.fromkeys(row.figure_id for row in rows):
            if figure := await self.figures.get(practice.node_id, key):
                frames[key] = figure
        for link in self._available(practice, rows, frames):
            if link.id == case_id:
                return link, frames[link.figure_id]
        return None

    async def save(self, practice: Practice, case_id: str, revision: int, state: dict) -> int:
        result = await self.resolve_case(practice, case_id)
        if not result:
            raise ConflictError(*_CHANGED)
        row, figure = result
        if row.revision == revision + 1 and row.state == state:
            return row.revision
        if row.revision != revision:
            raise ConflictError(*_CHANGED)
        try:
            spec = {**figure.spec, "walk": row.walk}
            valid_state(spec, state)
        except _BAD as error:
            raise InvalidReferenceError("本次进度与当前讲解不符。") from error
        if not await self.cases.save_state(row, state):
            raise ConflictError(*_CHANGED)
        # 模型案例自带的初值、浏览步骤和旋转相机不是用户调参。
        if self.study and self.nodes and figure.kind == "scene":
            previous = row.state if row.state.get("params") else {"params": row.walk.get("baseline", {})}
            entry = checkpoint(replace(figure, state=state, spec=spec), previous, "draft", case_id)
            if entry and (node := await self.nodes.get_by_id(practice.node_id)):
                kind, actor, evidence = entry
                evidence["practiceId"] = practice.id
                await self.study.record(region_id=node.region_id, node_id=practice.node_id,
                    message_id=practice.message_id, source_revision=practice.source_revision, actor=actor,
                    kind=kind, subject_id=figure.id, version=figure.version,
                    operation_id=f"{case_id}:{revision + 1}", evidence=evidence)
        return revision + 1
