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


def limits_for(spec: Spec) -> dict[str, tuple[Number, Number, Number]]:
    if spec["kind"] != "scene":
        return _LIMITS[spec["kind"]]
    return {c["key"]: (c["min"], c["max"], c["initial"]) for c in spec["controls"]}


def params(spec: Spec, raw: object) -> Params:
    limits = limits_for(spec)
    if not isinstance(raw, dict) or not raw.keys() <= limits.keys():
        raise ValueError("图解参数不适用")
    for name, value in raw.items():
        lo, hi, _ = limits[name]
        number(value, lo, hi)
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
    if kind == "scene":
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


def parse_patch(body: str | None, spec: Spec) -> Params | None:
    if not body or len(body) > 1024:
        return None
    try:
        raw = json.loads(body, object_pairs_hook=_unique)
        if isinstance(raw, dict) and set(raw) == {"kind", "params"} and raw["kind"] == "patch":
            return params(spec, raw["params"])
    except (ValueError, TypeError, ArithmeticError, RecursionError):
        pass
    return None
