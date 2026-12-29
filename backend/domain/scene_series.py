"""在编译期把数据集合降成现有的 count 和受限数学式。没有新的执行器。"""
from math import isclose
import re

from domain.scene_math import Compiler, number

_FIELDS = {"pos", "position", "size", "rot", "rotation", "scale", "pivot", "opacity", "radius",
           "thickness", "path", "points", "curve", "surface", "flow", "markerSize"}
_ALIAS = re.compile(r"\b(index|value)\b")


def collection(raw, series):
    if not isinstance(raw, dict) or "repeat" not in raw:
        return raw
    if not series or raw["repeat"] != "series" or "count" in raw or raw.get("type") == "group":
        raise ValueError("集合需要数列和可重复的实体，不能同时指定 count")

    def replace(expr):
        if isinstance(expr, list):
            return [replace(x) for x in expr]
        if isinstance(expr, str):
            return _ALIAS.sub(lambda m: "i" if m[1] == "index" else "at(i)", expr)
        return expr

    item = {k: v for k, v in raw.items() if k != "repeat"}
    item["count"] = "length"
    # 未指定位置时，默认沿 X 排布并居中。height 简写把底面固定在零平面。
    if "height" in item:
        if item.keys() & {"pos", "position", "size"} or item.get("type") != "box":
            raise ValueError("height 只适合未指定位置、尺寸的方体集合")
        h = item.pop("height")
        if not isinstance(h, str):
            number(h)
        item.update(pos=["i-(n-1)/2", f"({h})/2", 0], size=[.76, f"max(.001,abs({h}))", .76])
    elif not item.keys() & {"pos", "position"}:
        item["pos"] = ["i-(n-1)/2", 0, 0]
    return {k: replace(v) if k in _FIELDS else v for k, v in item.items()}


def _line(xs, ys):
    """所有点都落在同一条直线上才能推断，拒绝近似回归。"""
    if any(type(y) not in (int, float) for y in ys):
        return
    lo, hi = xs.index(min(xs)), xs.index(max(xs))
    scale = (ys[hi]-ys[lo]) / (xs[hi]-xs[lo])
    base = ys[lo] - scale * xs[lo]
    if all(isclose(y, base + scale*x, abs_tol=1e-8, rel_tol=1e-9) for x, y in zip(xs, ys)):
        return base, scale


def _expr(base, slope, name):
    return f"{base:.12g}+({slope:.12g})*{name}"


def bind_legacy(items, series, compiler):
    """兼容按数值逐个写出的等距实体。保留对象编号、标注目标和旧存档中的选中下标。"""
    n = len(series)
    if len(set(series)) < 3 or any(o["count"] == "length" for o in items):
        return False
    parents = {o.get("parent") for o in items}

    def style(o):
        return {k: v for k, v in o.items() if k not in ("id", "pos", "size")}

    for start in range(len(items)-n+1):
        group = items[start:start+n]
        first = group[0]
        if (first["type"] not in {"box", "sphere", "cylinder", "cone", "torus"} or first["count"] != 1
                or "name" in first or "info" in first or any(o["id"] in parents for o in group)
                or any(style(o) != style(first) for o in group[1:])):
            continue
        # 只接受一条等距轴和至少一个可由输入唯一确定的维度。
        changes = {}
        axes = []
        for field in ("pos", "size"):
            for j in range(3):
                values = [o[field][j] for o in group]
                if all(x == values[0] for x in values):
                    continue
                if field == "pos" and (line := _line(list(range(n)), values)):
                    axes.append((j, *line))
                else:
                    changes[field, j] = _line(series, values)
        if len(axes) != 1 or not changes or not all(changes.values()):
            continue
        axis, origin, step = axes[0]
        if not step:
            continue
        first["pos"][axis] = compiler.scalar(_expr(origin, step, "i"))
        first["count"] = compiler.scalar("length")
        for (field, j), (base, slope) in changes.items():
            expr = _expr(base, slope, "at(i)")
            first[field][j] = compiler.scalar(f"max(.001,abs({expr}))" if field == "size" else expr)
        # 存档中的对象索引不移动。未命名的旧副本不再绘制。
        for obj in group[1:]:
            obj["count"] = 0
        # 和原始整行对齐、覆盖整行的背景随同延展，保留两端的留白。
        center = origin + (n-1)*step/2
        for obj in items:
            if (obj["type"] != "box" or obj["count"] != 1 or obj.get("parent") != first.get("parent")
                    or obj["rot"] != [0, 0, 0] or obj["id"] in parents):
                continue
            width, pos = obj["size"][axis], obj["pos"][axis]
            if (type(width) in (float, int) and width >= (n-1)*abs(step)
                    and type(pos) in (float, int) and isclose(pos, center, abs_tol=1e-8)):
                obj["pos"][axis] = compiler.scalar(_expr(origin, step/2, "(length-1)"))
                obj["size"][axis] = compiler.scalar(_expr(width-(n-1)*abs(step), abs(step), "(length-1)"))
        return True
    return False


def check_binding(items, compiler: Compiler, environment, initial, motion_fields):
    """在初始快照探测几何，不再执行一次完整演示。数值、数量和可见位置分别核对。"""
    data = initial["@"]
    size = len(data)
    other = size+1 if size < 32 else size-1
    resized = data[:other] if other < size else [*data, data[-1]]
    normal = environment(0, initial)
    changed = environment(0, {**initial, "@": resized, "length": other})
    by_id = {obj["id"]: obj for obj in items}
    for obj in items:
        count = obj["count"]
        if (obj["type"] == "group" or not isinstance(count, str)
                or compiler.calculate(count, normal) != size or compiler.calculate(count, changed) != other):
            continue
        fields = [v for key, values in motion_fields(obj) if key != "count" for v in values]
        if not any("at" in compiler.programs.get(v, ()) and "i" in compiler.dependencies.get(v, ())
                   for v in fields):
            continue

        def geometry(env, i, n):
            ctx = {**env, "i": i, "n": n, "u": .37, "v": .61}
            current = obj
            while current:
                if compiler.calculate(current["opacity"], ctx) <= .001:
                    return None
                current = by_id.get(current.get("parent"))
            return tuple(round(compiler.calculate(v, ctx), 9) for v in fields)

        # 数值相同也要能区分副本。排除 value*0、只移动指针和不可见集合。
        env, n = (normal, size) if size > 1 else (changed, other)
        same = {**env, "@": [data[0]]*n}
        if len({geometry(same, j, n) for j in range(n)} - {None}) < 2:
            continue

        def responds(i):
            before = geometry(normal, i, size)
            if before is None:
                return False
            for x in (data[i]*.75, data[i]+1 if data[i]<999999 else data[i]-1):
                if data[i] == x:
                    continue
                probe = data.copy()
                probe[i] = x
                after = geometry(environment(0, {**initial, "@": probe}), i, size)
                if after is not None and before != after:
                    return True
            return False

        if all(responds(i) for i in dict.fromkeys([0, size-1, size//2])):
            return
    raise ValueError("数列未驱动可见集合的数量和形状，无法随输入更新。")
