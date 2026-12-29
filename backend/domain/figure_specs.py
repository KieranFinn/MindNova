"""图解入库、恢复、局部改参共用的边界。三维只接受声明式场景，二维只接受带数据的通用图。"""
import json
from functools import lru_cache
from typing import Any

from domain.casewalk import normalize_walk
from domain.lesson import normalize_lesson
from domain.scene_math import Number, number
from domain.scene_spec import normalize_scene, plain

Spec = dict[str, Any]
Params = dict[str, Number]
MAX_SPEC_BYTES = 131072
GRAPHS = {"network", "flow", "tree"}
_LIMITS = {
    "network": {"distance": (.5, 1.5, 1)}, "flow": {"spacing": (.6, 1.4, 1)},
    "tree": {"spacing": (.6, 1.4, 1)}, "chart": {"scale": (.5, 2, 1)},
}


def limits_for(spec: Spec, series=None) -> dict[str, tuple[Number, Number, Number]]:
    if spec["kind"] != "scene" and not spec.get("logic"):
        return _LIMITS[spec["kind"]]
    data = ()
    if any("range" in c for c in spec["controls"]):
        from domain.machine import series_for
        data = series_for(spec["logic"], series)
    return {c["key"]: (min(c["min"], min(data)), max(c["max"], max(data)), c["initial"])
            if c.get("range") == "series" else (c["min"], c["max"], c["initial"]) for c in spec["controls"]}


def params(spec: Spec, raw: object, series=None) -> Params:
    limits = limits_for(spec, series)
    if not isinstance(raw, dict) or not raw.keys() <= limits.keys():
        raise ValueError("图解参数不适用")
    for name, value in raw.items():
        lo, hi, _ = limits[name]
        number(value, lo, hi, integer=any(c["key"] == name and "options" in c for c in spec.get("controls", [])))
    return raw


def _network(spec: Spec) -> None:
    nodes, edges = spec.get("nodes"), spec.get("edges")
    if not isinstance(nodes, list) or not 2 <= len(nodes) <= 32:
        raise ValueError("节点清单无效")
    spec["nodes"] = [plain(text, 48) for text in nodes]
    if not isinstance(edges, list) or not 1 <= len(edges) <= 64:
        raise ValueError("连线清单无效")
    for edge in edges:
        if (not isinstance(edge, list) or len(edge) != 2 or edge[0] == edge[1]
                or not all(type(n) in (int, float) and 0 <= n < len(nodes) and int(n) == n for n in edge)):
            raise ValueError("连线没有指向两个不同节点")
        edge[:] = [int(n) for n in edge]
    if spec["kind"] == "tree":
        roots = set(range(len(nodes))) - {target for _, target in edges}
        if len(roots) != 1 or len(edges) != len(nodes)-1:
            raise ValueError("树形图的层级不明确")
        for _ in nodes:
            roots.update(target for source, target in edges if source in roots)
        if len(roots) != len(nodes):
            raise ValueError("树形图包含环")


def normalize(raw: Spec, *, stored: bool = False) -> Spec:
    if not isinstance(raw, dict) or not isinstance(raw.get("kind"), str):
        raise ValueError("缺少图解类型")
    kind = raw["kind"]
    script = raw.get("lesson")
    walk = raw.get("walk")
    if walk is not None and (not stored or script is not None):
        raise ValueError("讲解必须单独经过审核和校验")
    if "lesson" in raw or "walk" in raw:
        raw = {key: value for key, value in raw.items() if key not in ("lesson", "walk")}
    if "logic" in raw:
        from domain.machine import bind_ranges, execute, make_walk, narration, normalize_logic
        from domain.scene_spec import _control, _items
        if kind not in ("scene", "chart", "flow") or script is not None or (not stored and "narration" in raw):
            raise ValueError("运行规则仅供场景、流程图和序列图使用")
        data_only = kind == "scene" and isinstance(raw["logic"], dict) and "series" in raw["logic"]
        controls = [_control(v) for v in _items(raw.get("controls", []), 6, 0 if kind == "chart" or data_only else 1)]
        trajectory = None
        if kind == "chart" and isinstance(raw["logic"], dict) and "trace" in raw["logic"]:
            from domain.iteration import compile_trace
            logic, trajectory = compile_trace(raw["logic"], controls, stored=stored)
        else:
            logic = normalize_logic(raw["logic"], controls, stored=stored)
        defaults = {v["key"]: v["initial"] for v in controls}
        data = {k:v for k,v in raw.items() if k not in ("logic", "narration")}
        if kind == "scene":
            result = normalize_scene(data, stored=stored, logic=logic)
        elif kind == "flow":
            if data.keys() - {"kind","title","guide","goal","controls","nodes","edges"}:
                raise ValueError("动态流程图字段有误")
            _network(data)
            if any(rule.get("node", 32) >= len(data["nodes"]) for rule in logic["rules"]):
                raise ValueError("规则未绑定流程节点")
            result = dict(kind=kind, controls=controls, nodes=data["nodes"], edges=data["edges"],
                          **{k:plain(data.get(k), n) for k,n in (("title",80),("goal",160),("guide",200))})
            execute(logic, defaults)
        else:
            values = trajectory or logic.get("series")
            if not values or data.keys() - {"kind","title","guide","goal","controls","values","labels"}:
                raise ValueError("序列图需要有限数列")
            if trajectory is None:
                execute(logic, defaults)
            result = dict(kind="chart", controls=controls, values=values,
                          labels=[str(j) for j in range(len(values))],
                          **{k:plain(data.get(k), n) for k,n in (("title",80),("goal",160),("guide",200))})
        bind_ranges(logic, result["controls"])
        result["logic"] = logic
        if walk is not None:
            story = narration(result, raw.get("narration", {}))
            result["narration"] = story
            result["walk"] = make_walk(result, story, walk["review"], defaults, stored=True)
            walk = None
    elif kind == "scene":
        result = normalize_scene(raw, stored=stored)
    else:
        if kind not in _LIMITS:
            raise ValueError("无法识别这种图解")
        extra = {"nodes", "edges"} if kind in GRAPHS else {"values", "labels"}
        if not raw.keys() <= {"kind", "title", "params", "goal", "guide"} | extra:
            raise ValueError("图解含有多余字段")
        result = dict(raw)
        for key, size in (("title", 80), ("goal", 160), ("guide", 200)):
            if key in raw:
                result[key] = plain(raw[key], size)
        params(result, result.get("params", {}))
        if kind in GRAPHS:
            _network(result)
        else:
            values = raw.get("values")
            if not isinstance(values, list) or not 1 <= len(values) <= 32:
                raise ValueError("图解数据数量不适用")
            for v in values:
                number(v, -1e6, 1e6)
            if "labels" in raw:
                labels = raw["labels"]
                if not isinstance(labels, list) or len(labels) != len(values):
                    raise ValueError("数据和标签不匹配")
                result["labels"] = [plain(text, 48) for text in labels]
    if walk is not None:
        result["walk"] = normalize_walk(result, walk)
    elif lesson := normalize_lesson(result, script):
        result["lesson"] = lesson
    def size() -> int:
        return len(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())
    if size() > MAX_SPEC_BYTES:
        if not result.pop("lesson", None) or size() > MAX_SPEC_BYTES:
            raise ValueError("场景描述超出大小限制")
    return result


def _unique(pairs: list[tuple[str, Any]]) -> Spec:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("场景字段重复")
    return result


@lru_cache(maxsize=32)
def parse_body(body: str | None) -> Spec | None:
    """历史场景描述不可变。热记录复用已校验的描述，每幅图的状态独立保存。"""
    if not body or len(body) > MAX_SPEC_BYTES:
        return None
    try:
        return normalize(json.loads(body, object_pairs_hook=_unique), stored=True)
    except (ValueError, TypeError, ArithmeticError, RecursionError, KeyError):
        return None


def parse_patch(body: str | None, spec: Spec, series=None) -> Params | None:
    if not body or len(body) > 1024:
        return None
    try:
        raw = json.loads(body, object_pairs_hook=_unique)
        if isinstance(raw, dict) and set(raw) == {"kind", "params"} and raw["kind"] == "patch":
            return params(spec, raw["params"], series)
    except (ValueError, TypeError, ArithmeticError, RecursionError):
        pass
    return None
