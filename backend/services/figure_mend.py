"""把写得不够规整的图收拾到能画。只改名、截短、去掉坏掉的部分或退回静态，不补造内容。

安全、公式和运算量仍由 domain 的校验器把关，这里反复试的就是那套校验。
"""
from dataclasses import dataclass, field

from domain.casewalk import WalkError
from domain.figure_specs import GRAPHS, Spec, normalize
from domain.illustration_plan import _NUMBER
from domain.machine import normalize_logic
from domain.scene_spec import _control
from services.diagram_names import Names, tidy_names
from services.figure_words import BAD, Fixes, rows, words
from services.logic_mend import mend_logic, without_logic
from services.scene_mend import expanded, mend_scene

_KINDS = {"graph": "network", "mindmap": "tree", "process": "flow", "steps": "flow", "bar": "chart", "line": "chart"}
_CONTROL = {"key", "label", "unit", "min", "max", "initial", "value", "step", "default", "options"}


@dataclass(frozen=True)
class Drawn:
    spec: Spec
    names: Names = field(default_factory=Names)
    fixes: Fixes = field(default_factory=Fixes)


def _controls(raw: Spec, fixes: Fixes) -> tuple[list[Spec], Spec]:
    """返回可用滑杆，以及写坏的滑杆退成的固定值。"""
    good: dict[str, Spec] = {}
    fixed: Spec = {}
    for item in rows(raw.get("controls")):
        if not isinstance(item, dict) or not isinstance(item.get("key"), str) or item["key"] in good:
            continue
        item = {k: v for k, v in item.items() if k in _CONTROL}
        item["label"] = words(item.get("label"), 32, item["key"])
        if "unit" in item:
            item["unit"] = words(item["unit"], 20)
        for skip in ((), ("step",), ("step", "initial", "value", "default")):
            try:
                if len(good) < 6:
                    good[item["key"]] = _control({k: v for k, v in item.items() if k not in skip})
                    break
            except BAD:
                continue
        else:
            fixed[item["key"]] = next((item[k] for k in ("initial", "value", "default", "min")
                                       if type(item.get(k)) in (int, float)), 0)
            fixes["固定滑杆"] += 1
        if item["key"] not in good:
            fixed.setdefault(item["key"], item.get("initial") if type(item.get("initial")) in (int, float) else 0)
    return list(good.values()), {k: v for k, v in fixed.items() if k not in good}


def _graph(raw: Spec, fixes: Fixes) -> Spec:
    names: list[str] = []
    places: dict = {}
    for i, node in enumerate(rows(raw.get("nodes"))[:32]):
        text = next((node[k] for k in ("name", "label", "title", "text", "id") if node.get(k)), "") if isinstance(
            node, dict) else node
        if not (label := words(text, 48)):
            continue
        if label not in names:
            names.append(label)
        places.setdefault(i, names.index(label))
        places.setdefault(label, names.index(label))
        if isinstance(node, dict) and isinstance(node.get("id"), str):
            places.setdefault(node["id"], names.index(label))
    edges: list[list[int]] = []
    source = rows(raw.get("edges"))
    for edge in source:
        if isinstance(edge, dict):
            edge = [edge.get("from", edge.get("source")), edge.get("to", edge.get("target"))]
        pair = [places.get(v) if type(v) in (int, float, str) else None for v in edge[:2]] if isinstance(edge, list) else []
        if (len(pair) == 2 and None not in pair and pair[0] != pair[1] and pair not in edges and len(edges) < 64
                and (raw["kind"] != "network" or pair[::-1] not in edges)):
            edges.append(pair)
    fixes["去掉连线"] += len(source) - len(edges)
    if len(names) < 2 or not edges:
        raise WalkError("节点或连线太少，画不成图")
    return dict(nodes=names, edges=edges)


def _chart(raw: Spec, evidence: str, fixes: Fixes) -> Spec:
    """图表里的数必须能在原文里找到，找不到的那一项不画。"""
    numbers = {float(x) for x in _NUMBER.findall(evidence.replace("−", "-"))}
    labels, values = rows(raw.get("labels")), rows(raw.get("values"))
    kept = [(words(labels[i], 48), v) for i, v in enumerate(values[:32])
            if i < len(labels) and words(labels[i], 48) and type(v) in (int, float) and float(v) in numbers]
    fixes["去掉没出处的数"] += len(values) - len(kept)
    if len(kept) < 2:
        raise WalkError("图表里的数在原文中找不到")
    return dict(labels=[r[0] for r in kept], values=[r[1] for r in kept])


def _kind(raw: Spec) -> str:
    kind = _KINDS.get(str(raw.get("kind")), raw.get("kind"))
    if rows(raw.get("objects")):
        return "scene"
    if rows(raw.get("nodes")):
        return kind if kind in GRAPHS else "flow"
    if rows(raw.get("values")) or isinstance(raw.get("logic"), dict):
        return "chart"
    raise WalkError("模型没有写出画面")


def mend(raw: Spec, parts: Spec, evidence: str) -> Drawn:
    """返回通过正式校验的图。确实画不出来才报错。"""
    fixes = Fixes()
    if isinstance(raw.get("figure"), dict):
        raw = {**raw, **raw["figure"]}
    if raw.get("supported") is False:
        raise WalkError("模型认为这条回答没有适合画的内容")
    kind = _kind(raw)
    title = words(raw.get("title"), 80) or words(raw.get("goal"), 80, "图解")
    head = dict(kind=kind, title=title, goal=words(raw.get("goal"), 160, title),
                guide=words(raw.get("guide"), 200, "点选画面里的部分查看说明，拖动可以换个角度看。"))
    raw = {**raw, **head}
    if kind == "scene":
        raw = expanded(raw, parts, fixes)
    raw, names = tidy_names(raw)
    fixes["改名"] += len(names)
    controls, constants = _controls(raw, fixes)

    def finish(raw: Spec, logic: Spec | None, controls: list[Spec], constants: Spec, graph: Spec | None = None) -> Spec:
        if kind == "scene":
            data = mend_scene(raw, normalize_logic(logic, controls) if logic else None, controls, constants, fixes)
        else:
            data = {**head, **(graph or (_graph(raw, fixes) if kind in GRAPHS else {} if logic else _chart(raw, evidence, fixes)))}
            if logic:
                data["controls"] = controls
        spec = normalize({**data, "logic": logic} if logic else data)
        fixes["去掉没用的滑杆"] += len(data.get("controls", [])) - len(spec.get("controls", []))
        return spec

    spec = None
    if isinstance(raw.get("logic"), dict) and kind in ("scene", "flow", "chart"):
        try:
            graph = _graph(raw, fixes) if kind == "flow" else None
            ready = mend_logic(raw, kind, controls, constants, fixes, graph)
            spec = finish(raw, ready.logic, ready.controls, constants,
                          dict(nodes=ready.nodes, edges=ready.edges) if graph else None)
        except BAD:
            fixes["改成没有规则"] += 1
            raw, start = without_logic(raw, kind)
            constants = {**constants, **start}
    if spec is None and kind == "tree":
        try:
            spec = finish(raw, None, controls, constants)
        except BAD:
            # 不是单根的层级，按有方向的关系画。
            kind = head["kind"] = "flow"
            raw = {**raw, "kind": kind}
            fixes["改图类型"] += 1
    return Drawn(spec or finish(raw, None, controls, constants), names, +fixes)
