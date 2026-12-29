"""同一次生成内先审图再写案例。模型提供语义判断，本地只准改校验过的图解数据。"""
from copy import deepcopy
from dataclasses import dataclass

from domain.casewalk import WalkError, decisions_for
from domain.figure_specs import GRAPHS, Spec, limits_for, normalize
from domain.illustration_plan import planned
from domain.lesson import outgoing
from domain.scene_spec import plain

_DEFAULTS = {"pos": [0]*3, "rot": [0]*3, "pivot": [0]*3, "scale": [1]*3, "size": [1]*3,
             "opacity": 1, "count": 1, "smooth": False, "closed": False}
_COMMON = {"title", "guide", "goal"}
_SCENE = {"controls", "duration", "vars", "objects", "remove", "readings", "cues", "camera"}
_NAMES = {"kind": "图类型", "nodes": "节点", "edges": "连线", "values": "数值", "labels": "数据标签",
          "duration": "时间轴", "controls": "调节器", "vars": "联动公式", "objects": "部件或运动",
          "readings": "读数", "cues": "时点说明", "camera": "初始镜头", "title": "标题",
          "guide": "操作说明", "goal": "讲解目标"}


@dataclass(frozen=True)
class Reviewed:
    spec: Spec
    review: str
    changes: list[str]
    params: Spec
    decisions: list[Spec]


def original_decisions(spec: Spec) -> list[Spec]:
    if "nodes" in spec:
        return []
    if spec.get("walk"):
        return spec["walk"].get("decisions", [])
    result = []
    for i, step in enumerate(spec.get("lesson", [])):
        if len(step.get("choices", [])) > 1:
            group = {"title": step.get("title", f"第 {i+1} 步"),
                     "options": [opt["label"] for opt in step["choices"]]}
            if "at" in step:
                group["at"] = step["at"]
            result.append(group)
    return result


def outline(spec: Spec) -> Spec:
    """保留核对空间关系所需的尺寸、坐标、路径和表达式。省去默认量和程序缓存。"""
    result = {k: v for k, v in spec.items() if k not in ("lesson", "walk", "programs", "objects", "params")}
    if "logic" in spec:
        result.pop("narration", None)
        result["logic"] = {k:v for k,v in spec["logic"].items() if k != "code"}
    if "objects" in spec:
        result["objects"] = [{k: v for k, v in item.items() if v != _DEFAULTS.get(k)}
                             for item in spec["objects"]]
    return result


def parameters(spec: Spec, state: Spec) -> Spec:
    values = {**spec.get("params", {}), **state.get("params", {})}
    return {key: values[key] if key in values and lo <= values[key] <= hi else default
            for key, (lo, hi, default) in limits_for(spec, state.get("series")).items()}


def _reach(start: set[int], edges: list, both: bool = False) -> set[int]:
    reached = set(start)
    while True:
        count = len(reached)
        for a, b in edges:
            if a in reached:
                reached.add(b)
            if both and b in reached:
                reached.add(a)
        if count == len(reached):
            return reached


def issues(spec: Spec) -> list[str]:
    """列出机械可判定的矛盾，连同原图送审。允许闭环关系和有出口的迭代。"""
    if "nodes" not in spec:
        if "values" in spec and len(set(spec.get("labels", []))) != len(spec["values"]):
            return ["数据项需要明确且不重复的标签"]
        return []
    nodes, edges = spec["nodes"], spec["edges"]
    directed = spec["kind"] != "network"
    all_ids = set(range(len(nodes)))
    flags = []
    if len({n.strip().casefold() for n in nodes}) != len(nodes):
        flags.append("节点名称重复")
    if len({(a, b) if directed else tuple(sorted((a, b))) for a, b in edges}) != len(edges):
        flags.append("相同连线重复")
    if _reach({0}, edges, True) != all_ids:
        flags.append("存在与整体无关的孤立部分")
    if directed:
        starts = all_ids - {b for _, b in edges}
        ends = all_ids - {a for a, _ in edges}
        if starts and _reach(starts, edges) != all_ids:
            flags.append("部分节点无法从入口抵达")
        if ends and _reach(ends, [(b, a) for a, b in edges]) != all_ids:
            flags.append("部分路径无法到达任何结果")
        if starts and not ends:
            flags.append("流程有起点却没有可到达的终点")
    return flags


def connections(spec: Spec) -> list[Spec]:
    if "nodes" not in spec:
        return []
    return [{"node": i, "name": name, "out": sorted(outgoing(spec, i))}
            for i, name in enumerate(spec["nodes"])]


def _merge(data: Spec, patch: Spec) -> Spec:
    kind = data["kind"]
    allowed = ({"nodes", "edges", "kind"} if kind in GRAPHS else
               {"values", "labels"} if kind == "chart" else _SCENE)
    if not patch or patch.keys() - (_COMMON | allowed):
        raise WalkError("图解修正缺少内容或包含不允许的字段")
    updated = deepcopy(data)
    if "kind" in patch and patch["kind"] != kind:
        if patch["kind"] not in GRAPHS:
            raise WalkError("不能把原图改成其他类型的演示")
        updated.pop("params", None)
    if kind == "scene" and ("objects" in patch or "remove" in patch):
        # 以部件 ID 指定局部修正。类型改变时重建该部件，避免残留不兼容的几何描述。
        items = {o["id"]: o for o in updated["objects"]}
        removed = patch.get("remove", [])
        if not isinstance(removed, list) or len(removed) > 72:
            raise WalkError("移除部件的清单不正确")
        for key in removed:
            if not isinstance(key, str) or key not in items:
                raise WalkError("不能移除不存在的部件")
            del items[key]
        edits = patch.get("objects", [])
        if not isinstance(edits, list) or len(edits) > 72:
            raise WalkError("部件修正清单不正确")
        seen = set()
        for item in edits:
            key = item.get("id") if isinstance(item, dict) else None
            if not isinstance(key, str) or key in seen or key in removed:
                raise WalkError("修正部件的编号缺失或重复")
            seen.add(key)
            old = items.get(key, {})
            if "type" in item and item["type"] != old.get("type"):
                old = {}
            blended = {**old, **item}
            items[key] = {k: v for k, v in blended.items() if v is not None}
        updated["objects"] = list(items.values())
    updated.update({k: v for k, v in patch.items() if k not in {"objects", "remove"}})
    return updated


def _validate(spec: Spec) -> None:
    errors = issues(spec)
    if errors:
        raise WalkError("图解仍有逻辑问题，" + "、".join(errors))


def _changes(old: Spec, new: Spec) -> list[str]:
    def links(spec):
        return {(spec["nodes"][a], spec["nodes"][b]) for a, b in spec["edges"]}
    changes = []
    if "nodes" in old:
        old_links, new_links = links(old), links(new)
        for word, diff in (("删除", old_links-new_links), ("新增", new_links-old_links)):
            if diff:
                changes.append(f"{word} {len(diff)} 条连线")
                for a, b in sorted(diff)[:3]:
                    changes.append(word + " " + a[:36] + " → " + b[:36])
    if "objects" in old:
        a, b = ({o["id"]: o for o in obj["objects"]} for obj in (old, new))
        changed = sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k))
        if changed:
            names = [(b.get(k) or a[k]).get("name", k) for k in changed]
            changes.append(f"修改 {len(changed)} 个部件，" + "、".join(names[:4])[:78])
    for key, name in _NAMES.items():
        if old.get(key) != new.get(key) and key not in ("edges", "objects"):
            changes.append("更新" + name)
    return changes


def review(original: Spec, state: Spec, response: Spec, material: str) -> Reviewed:
    status = response.get("status")
    if status not in ("keep", "fix"):
        raise WalkError("模型未能确认图中的逻辑关系")
    note = plain(response.get("review"), 240)
    if len(note) < 5:
        raise WalkError("模型没有给出具体的核对依据")
    before = original_decisions(original)
    base = {k: v for k, v in original.items() if k not in {"programs", "walk", "lesson"}}
    patch = response.get("patch", {})
    if not isinstance(patch, dict) or (status == "fix") != bool(patch):
        raise WalkError("图解核对结论和实际修订不一致")
    patch = dict(patch)
    choices = patch.pop("decisions", before)
    if status == "keep":
        spec = {k: v for k, v in original.items() if k not in {"walk", "lesson"}}
        changes: list[str] = []
    else:
        revised = _merge(base, patch) if patch else deepcopy(base)
        if "values" in revised and revised["values"] != base["values"]:
            # 只接受问答中能逐个核对的原始数字。绝不能用输入 JSON 的下标充当证据。
            spec = planned(revised, material)
        else:
            spec = normalize(revised, stored=True)
        changes = _changes(original, spec)
        if choices != before:
            changes.append("修正备选条件")
        if not changes:
            raise WalkError("模型指出了错误但没有提交有效修正")
    _validate(spec)
    return Reviewed(spec, note, changes, parameters(spec, state), decisions_for(spec, choices))


def initial(result: Spec, material: str) -> Reviewed:
    """新建图由绘图阶段先自查，校验后的最终结构才交给案例阶段。"""
    spec = planned({k: v for k, v in result.items() if k not in {"review", "lesson", "walk", "decisions"}}, material)
    spec.pop("lesson", None)
    _validate(spec)
    note = plain(result.get("review"), 240)
    if len(note) < 5:
        raise WalkError("模型没有说明图解的核对依据")
    if spec.get("logic"):
        return Reviewed(spec, note, [], parameters(spec, {}), [])
    return Reviewed(spec, note, [], parameters(spec, {}), decisions_for(spec, result.get("decisions", [])))
