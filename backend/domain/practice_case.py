"""把题目执行路径绑定到不可变的图形结构。图号、题号只在本次材料中有效，不能引用外部记录。"""
from dataclasses import dataclass
from typing import Protocol
from uuid import uuid4

from domain.casewalk import check_scene_steps, normalize_walk
from domain.figure_review import connections, outline, parameters
from domain.figure_specs import Spec, params
from domain.figures import Figure
from domain.lesson import outgoing
from domain.practice import Practice


@dataclass(frozen=True)
class Case:
    id: str
    node_id: str
    message_id: str
    practice_id: str
    question: int
    figure_id: str
    framework: str
    walk: Spec
    targets: dict[str, int]
    priority: int
    state: Spec
    revision: int
    from_case: str | None = None
    question_id: str = ""


def coverage(practice: Practice, cases: list[Case]) -> dict:
    """只对已作答的题给出当时题号和图名引用。未答题计入汇总，不公开题干、答案、路径或未来题序。"""
    topics: dict[int, list[str]] = {n: [] for n in range(len(practice.items)) if n not in practice.disputed}
    for case in cases:
        if case.practice_id == practice.id and case.question in topics:
            topics[case.question].append(case.figure_id)
    answered = []
    for i, q in enumerate(practice.orders[0][:len(practice.rounds[0])]):
        if q in topics:
            answered.append({"number":i+1, "views":topics.pop(q)})
    return {"practiceId":practice.id, "number":practice.number, "answered":answered,
            "pendingGaps": sum(not views for views in topics.values()),
            "pendingLinked": sum(bool(views) for views in topics.values())}


class CaseStore(Protocol):
    async def cases(self, practice: Practice, key: str | None = None) -> list[Case]: ...
    async def attach(self, rows: list[Case]) -> None: ...
    async def save_state(self, row: Case, state: Spec) -> bool: ...


@dataclass(frozen=True)
class Task:
    practice: Practice
    index: int

    @property
    def item(self) -> dict:
        return self.practice.items[self.index]

    def brief(self, number: int, compact: bool = False) -> dict:
        opts = self.item["options"]
        correct = self.item["correct"]

        def option(n: int) -> dict:
            # 模型只得到本题内的临时标签，不发送用户选择和持久化编号。
            row = {"key": f"o{n}", "text": opts[n]["text"]}
            if not compact:
                row["why"] = opts[n]["why"]
            return row

        return {
            "q": number, "topic": self.item["topic"], "question": self.item["prompt"],
            "answer": option(correct),
            "others": [option(i) for i in range(len(opts)) if i != correct],
        }


def catalog(spec: Spec, current: Spec, index: int) -> dict:
    """只给出建模需要的关系、部件、变量和公式，不传入用户手势、学习记录和机器字节码。"""
    data = outline(spec)
    if "nodes" in spec:
        data = {**data, "adjacency": connections(spec)}
    elif "objects" in spec:
        # 名称不足以判断运动方向和传动关系。保留运动、流动、可见性和层级，省去静态网格与涂装。
        def changing(value: object) -> bool:
            return isinstance(value, str) or isinstance(value, list) and any(changing(x) for x in value)
        identity = {"id", "type", "name", "info", "parent", "flow", "count", "dots"}
        motion = {"pos", "rot", "scale", "pivot", "size", "opacity", "radius", "surface", "curve"}
        data["objects"] = [{k: v for k, v in obj.items() if k in identity or (k in motion and changing(v))}
                           for obj in data["objects"]]
        data["current"] = current
    if decisions := spec.get("walk", {}).get("decisions"):
        data["decisions"] = decisions
    return {"view": index, **data}


def _tidy(value: str) -> str:
    return " ".join(value.split())


def _index(n: object, size: int) -> int:
    if type(n) is not int or not 0 <= n < size:
        raise ValueError("题目或图示编号不存在")
    return n


def _answers(question: dict, hints: object, length: int) -> dict[str, int]:
    """临时标签仅在当前题有效，写入时转换为永久选项编号。"""
    targets = {}
    if isinstance(hints, list):
        for hint in hints[:2]:
            if not isinstance(hint, list) or len(hint) != 2 or not isinstance(hint[0], str):
                continue
            text, step = hint
            if type(step) is not int or not 0 <= step < length:
                continue
            for i, option in enumerate(question["options"]):
                if i != question["correct"] and text == f"o{i}":
                    targets[option["id"]] = step
    return targets


def _reject(spec: Spec, refs: list, i: int, against: object) -> list[dict]:
    if isinstance(against, list) and against and all(isinstance(a, dict) for a in against):
        # 也接受与主案例相同的显式引用，仍经过 normalize_walk 逐边复核。
        return against
    if "nodes" in spec:
        needed = outgoing(spec, refs[i]) - set(refs[i+1:i+2])
        if spec["kind"] == "network" and i:
            needed.discard(refs[i-1])
        if needed:
            if isinstance(against, str):
                against = [against]
            if not isinstance(against, list) or len(against) != len(needed):
                raise ValueError("缺少真实分支的排除依据")
            return [{"to": k, "reason": reason} for k, reason in zip(sorted(needed), against)]
    if isinstance(against, list) and len(against) == 2 and all(isinstance(s, str) for s in against):
        return [{"label": against[0], "reason": against[1]}]
    if isinstance(against, str) and against.strip():
        return [{"label": "另一种判断", "reason": against}]
    raise ValueError("没有提供本步另一种判断的排除理由")


def _steps(spec: Spec, trace: object) -> list[Spec]:
    if not isinstance(trace, list) or not 2 <= len(trace) <= 32:
        raise ValueError("缺少执行过程")
    if all(isinstance(row, dict) for row in trace):
        return trace  # 模型沿用非压缩的主案例协议时，复用同一套完整校验
    if not all(isinstance(row, list) and len(row) == 5 for row in trace):
        raise ValueError("步骤格式不完整")
    refs = [row[0] for row in trace]
    if "nodes" in spec:
        refs = [spec["nodes"].index(k) if isinstance(k, str) else _index(k, len(spec["nodes"])) for k in refs]
    result = []
    for i, raw in enumerate(trace):
        focus, clue, why, after = raw[:4]
        reject = _reject(spec, refs, i, raw[4])
        row: Spec = {"clue": clue, "why": why, "result": after, "reject": reject}
        if "nodes" in spec:
            row["node"] = refs[i]
        elif "objects" in spec:
            at = spec["duration"] * i / len(trace)
            if isinstance(focus, list) and len(focus) == 2 and isinstance(focus[0], (int, float)):
                at, focus = focus
            keys = focus if isinstance(focus, list) else [focus]
            names = {o["id"]: o.get("name", o["id"]) for o in spec["objects"]}
            row.update(at=at, focus=keys, title=("、".join(names[k] for k in keys) or spec["title"])[:56])
        else:
            keys = focus if isinstance(focus, list) else [focus]
            labels = spec.get("labels") or [str(v) for v in spec["values"]]
            row.update(focus=keys, title="、".join(labels[_index(k, len(labels))] for k in keys)[:56])
        result.append(row)
    return result


def _build(raw: dict, task: Task, figure: Figure, parent: Case | None, rank: int) -> Case:
    item, spec = task.item, figure.spec
    if spec.get("logic"):
        raise ValueError("动态模型的运行记录不能用固定题目路径覆盖")
    if not spec.get("walk") or not any(a.message_id == task.practice.message_id for a in figure.anchors):
        raise ValueError("不是这轮回答的框架")
    if (not isinstance(raw.get("answer"), str)
            or _tidy(raw["answer"]) != _tidy(item["options"][item["correct"]]["text"])):
        raise ValueError("案例结论和题目不一致")
    given = _tidy(item["prompt"])
    if parent:
        given = parent.walk["steps"][-1]["result"]
    elif isinstance(raw.get("input"), str) and raw["input"].strip():
        excerpt = _tidy(raw["input"])
        if excerpt not in given:
            raise ValueError("案例输入没有对应原题")
        given = excerpt
    if len(given) > 160:
        raise ValueError("案例必须引用一段可辨认的原题")
    source = {
        "given": given, "aim": "判断" + item["topic"], "changes": [], "review": spec["walk"]["review"],
        "steps": _steps(spec, raw.get("trace", raw.get("steps"))),
    }
    if any("decision" in step or "choice" in step for step in source["steps"]):
        source["decisions"] = spec["walk"].get("decisions", [])
    if spec["kind"] == "scene":
        source["baseline"] = {**parameters(spec, figure.state), **params(spec, raw.get("params", {}))}
    elif raw.get("params"):
        raise ValueError("不允许通过题目修改二维图的结构或数据")
    walk = normalize_walk(spec, source)
    check_scene_steps(spec, walk)
    targets = _answers(item, raw.get("mistakes"), len(walk["steps"]))
    p = task.practice
    return Case(str(uuid4()), p.node_id, p.message_id, p.id, task.index, figure.id, figure.framework, walk, targets,
                rank, {}, 1, parent.id if parent else None, item["id"])


def link_cases(views: dict[int, Figure], tasks: list[Task], raw: object) -> list[Case]:
    """同一题可经过多张图。有前置框架时只能消费已通过验证的同一道题的结果，不允许环。"""
    if not isinstance(raw, list) or not tasks:
        return []
    links: dict[tuple[int,int], Case] = {}
    for rank, route in enumerate(raw[:min(180, max(12, len(tasks)*len(views)*2))]):
        if not isinstance(route, dict):
            continue
        try:
            q = route["q"]
            view = route["view"]
            if type(q) is not int or type(view) is not int or (q, view) in links:
                continue
            task = tasks[_index(q-1, len(tasks))]
            parent = None
            if "fromView" in route:
                if type(route["fromView"]) is not int:
                    continue
                parent = links[(q, route["fromView"])]
            links[(q,view)] = _build(route, task, views[view], parent, rank)
        except (ValueError, TypeError, ArithmeticError, RecursionError, KeyError, IndexError):
            # 一个不适用的视角不得清空其他题的有效路径，更不能修改原图或题目。
            continue
    return list(links.values())
