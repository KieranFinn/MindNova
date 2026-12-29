"""模型描述对象及其讲解。跳转只能引用现有对象和连线，数据中不包含可执行逻辑。"""
from typing import Any

from domain.scene_math import number
from domain.scene_spec import plain

Spec = dict[str, Any]
_TEXT = {"title": 56, "text": 220}
_BASE = {"title", "text", "focus", "example", "choices", "next"}


def _index(value: object, count: int) -> int:
    return int(number(value, 0, count - 1, integer=True))


def outgoing(spec: Spec, node: int) -> set[int]:
    edges = spec["edges"]
    result = {b for a, b in edges if a == node}
    if spec["kind"] == "network":
        result.update(a for a, b in edges if b == node)
    return result


def _choices(raw: Spec, item: Spec, permitted: set[int]) -> None:
    choices = raw.get("choices", [])
    seen: set[int] = set()
    labels: list[Spec] = []
    if isinstance(choices, list) and len(choices) <= 32:
        for choice in choices:
            if not isinstance(choice, dict) or choice.keys() != {"to", "label"}:
                continue
            try:
                target = _index(choice["to"], 32)
                label = plain(choice["label"], 60)
            except ValueError:
                continue
            if target in permitted and target not in seen:
                labels.append({"to": target, "label": label})
                seen.add(target)
    if labels:
        item["choices"] = labels
    if "next" in raw:
        try:
            target = _index(raw["next"], 32)
        except ValueError:
            return
        # 自动选路必须给出理由。用户仍能从实际存在的其他边改走另一条路。
        if target in seen:
            item["next"] = target


def _beat(spec: Spec, value: object, position: int, count: int) -> Spec:
    scene, graph = spec["kind"] == "scene", "nodes" in spec
    extra = {"at", "camera", "zoom"} if scene else {"seconds"}
    if not isinstance(value, dict) or value.keys() - (_BASE | extra):
        raise ValueError("讲解步骤不正确")
    item = {key: plain(value[key], limit) for key, limit in _TEXT.items() if key in value}
    if "text" not in item:
        raise ValueError("缺少讲解内容")
    example = value.get("example")
    if isinstance(example, list) and len(example) == 2:
        item["example"] = [plain(part, 96) for part in example]
    targets = value.get("focus", [])
    if not isinstance(targets, list):
        targets = [targets]
    if scene:
        at = number(value.get("at", 0 if not position else None), 0, spec["duration"])
        if at >= spec["duration"] or (not position and at != 0):
            raise ValueError("镜头时间不正确")
        item["at"] = at
        ids = {obj["id"] for obj in spec["objects"]}
        if len(targets) > 5 or not all(isinstance(key, str) and key in ids for key in targets):
            raise ValueError("讲解引用了不存在的部件")
        item["focus"] = list(dict.fromkeys(targets))
        if "camera" in value:
            camera = value["camera"]
            if not isinstance(camera, list) or len(camera) != 2:
                raise ValueError("讲解视角不正确")
            item["camera"] = [number(camera[0], -360, 360), number(camera[1], -89, 89)]
        if "zoom" in value:
            item["zoom"] = number(value["zoom"], .65, 3.5)
    else:
        if not 1 <= len(targets) <= (1 if graph else 5):
            raise ValueError("讲解引用数量不正确")
        size = len(spec["nodes"] if graph else spec["values"])
        item["focus"] = list(dict.fromkeys(_index(v, size) for v in targets))
        if "seconds" in value:
            item["seconds"] = number(value["seconds"], 1, 30)
    allowed = outgoing(spec, item["focus"][0]) if graph else set(range(position + 1, count))
    _choices(value, item, allowed)
    return item


def normalize_lesson(spec: Spec, raw: object) -> list[Spec]:
    """讲解是可选的。只保留校验通过的内容，缺省时让播放器基于已知结构导览。"""
    if not isinstance(raw, list) or not 1 <= len(raw) <= 32:
        return []
    graph = "nodes" in spec
    seen: set[int] = set()
    beats = []
    for i, value in enumerate(raw):
        try:
            entry = _beat(spec, value, i, len(raw))
        except (ValueError, TypeError, ArithmeticError):
            if graph:
                continue
            # 顺序脚本不可删掉一个阶段后继续套用原来的下标。
            return []
        if graph:
            node = entry["focus"][0]
            if node in seen:
                continue
            seen.add(node)
        if "at" in entry and beats and entry["at"] <= beats[-1]["at"]:
            return []
        beats.append(entry)
    return beats


def valid_tour(spec: Spec, raw: object) -> None:
    if (not isinstance(raw, dict) or raw.keys() - {"mode", "path", "index", "elapsed", "manual", "other", "scripted", "compare"}
            or raw.get("mode") not in ("guide", "all") or type(raw.get("manual")) is not bool
            or raw.get("scripted", False) is not bool(spec.get("lesson") or spec.get("walk"))):
        raise ValueError("讲解状态无效")
    path = raw.get("path")
    if not isinstance(path, list) or not 1 <= len(path) <= (96 if spec.get("logic") else 32):
        raise ValueError("讲解路径过长")
    graph = "nodes" in spec
    steps = spec.get("walk", {}).get("steps", [])
    if steps and path != [step.get("node", i) for i, step in enumerate(steps)]:
        raise ValueError("案例讲解路径与图解不符")
    beats = steps or spec.get("lesson", [])
    size = len(spec["nodes"]) if graph else len(beats) or (len(spec["values"]) if "values" in spec else 32)
    if any(type(i) is not int or not 0 <= i < size for i in path) or len(set(path)) != len(path):
        raise ValueError("讲解节点无效")
    for a, b in zip(path, path[1:]):
        if graph:
            linked = b in outgoing(spec, a)
        else:
            choices = beats[a].get("choices", []) if beats else []
            linked = b in {choice["to"] for choice in choices} if choices else b == a + 1
        if not linked:
            raise ValueError("讲解路径与图解不符")
    if type(raw.get("index")) is not int or not 0 <= raw["index"] < len(path):
        raise ValueError("讲解位置无效")
    if "compare" in raw:
        if not steps or raw["mode"] != "guide" or type(raw["compare"]) is not int or not (
            0 <= raw["compare"] < len(steps[raw["index"]]["reject"])
        ):
            raise ValueError("对照项无效")
    number(raw.get("elapsed"), 0, 180)


def align_lesson(spec: Spec, state: Spec) -> Spec:
    """离线导览换成模型讲解后，当前现场按原节点或物理时间定位。"""
    tour = state.get("tour") if isinstance(state, dict) else None
    if not spec.get("lesson") or not isinstance(tour, dict) or tour.get("scripted"):
        return state
    if "nodes" in spec:
        # 节点序号稳定。已走过的分支是用户选择，未走过的部分由新脚本重新决定。
        valid_tour({k: v for k, v in spec.items() if k != "lesson"}, tour)
        path = tour["path"][:tour["index"] + 1]
        return {**state, "tour": {**tour, "path": path, "scripted": True}}
    # 场景和图表的章节数由新讲解决定，客户端按时刻或柱子的原编号重新定位。
    return {k: v for k, v in state.items() if k != "tour"}
