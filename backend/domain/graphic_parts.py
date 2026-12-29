"""将已核准的数据包编译到场景原语中。已保存的图解和导出文件不依赖包目录。"""
from typing import Protocol

from domain.casewalk import WalkError
from domain.scene_math import symbol


class PartLibrary(Protocol):
    def snapshot(self) -> dict: ...


_ALLOWED = {"part", "id", "parent", "name", "info", "size", "pos", "rot", "pivot", "scale",
            "opacity", "material", "color", "pieces"}


def _scaled(size, scale):
    def vector(value):
        if isinstance(value, list):
            if len(value) != 3:
                raise WalkError("部件尺寸需要三个方向的数值")
            return value
        return [value] * 3

    def pair(a, b):
        if type(a) not in (str, int, float) or type(b) not in (str, int, float):
            raise WalkError("部件尺寸无效")
        return a if b == 1 else b if a == 1 else f"({a})*({b})"
    return [pair(a, b) for a, b in zip(vector(size), vector(scale))]


def expand_parts(raw: dict, parts: dict) -> dict:
    items = raw.get("objects")
    if not isinstance(items, list) or not any(isinstance(o, dict) and "part" in o for o in items):
        return raw
    if len(items) > 72 or raw.get("kind", "scene") != "scene":
        raise WalkError("图形包只适用于有限的三维场景")
    result = []
    for index, item in enumerate(items):
        if not isinstance(item, dict) or "part" not in item:
            result.append(item)
            continue
        part = item["part"]
        if not isinstance(part, str) or part not in parts:
            raise WalkError("图中引用了本次没有提供的部件")
        if item.keys() - _ALLOWED:
            raise WalkError("组合部件包含不适用的几何字段")
        source = parts[part]
        ident = symbol(item.get("id"), variable=False)
        owner = {k: v for k, v in item.items() if k not in ("part", "pieces", "size", "color", "material")}
        owner.update(type="group", scale=_scaled(item.get("size", 1), item.get("scale", 1)))
        if "color" in item:
            owner["color"] = item["color"]
        result.append(owner)
        for n, primitive in enumerate(source["objects"]):
            body = dict(primitive, parent=ident, id=f"mglPart_{index}_{n}")
            for k in ("color", "material"):
                if k in item and k not in body:
                    body[k] = item[k]
            if "pieces" in item:
                if not source.get("adjustable"):
                    raise WalkError("该部件不支持修改重复单元数")
                if "count" in body:
                    lo, hi = source["adjustable"]
                    pieces = item["pieces"]
                    if type(pieces) is str:
                        controls = raw.get("controls", [])
                        control = next((c for c in controls if isinstance(c, dict) and c.get("key") == pieces), None)
                        if not control or not lo <= control.get("min", 0) <= control.get("max", 0) <= hi:
                            raise WalkError("部件数量需要引用允许范围内的控件")
                    elif type(pieces) not in (int, float) or not lo <= pieces <= hi or int(pieces) != pieces:
                        raise WalkError("部件数量应为允许范围内的整数")
                    body["count"] = pieces
            result.append(body)
        if len(result) > 72:
            raise WalkError("部件展开后过多，请减少非必要的装饰")
    return {**raw, "objects": result}
