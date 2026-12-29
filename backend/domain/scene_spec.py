"""通用三维场景的边界与规范化。只认识几何体、局部坐标、参数及时间，没有题材分类。"""
import math
import re
from typing import Any

from domain.scene_math import Compiler, Number, Scalar, number, symbol
from domain.scene_series import bind_legacy, check_binding, collection

Spec = dict[str, Any]
SHAPES = {"box", "sphere", "cone", "cylinder", "torus", "group", "tube", "arrow", "surface"}
_TIME = {"t", "p"}
_COPY = {"i", "n"}
_LINE = {"tube", "arrow"}
_FORBIDDEN = re.compile(r"(?i)(?:\w+://|javascript:|data:|<[/!a-z][^>]*>|[\x00-\x1f\u007f-\u009f\u202a-\u202e\u2066-\u2069])")
# 只保存有限的外观角色。需要表达物理含义时仍保存确切色值；旧图也按原色恢复。
_COLOR_ROLES = frozenset({"auto", "accent", "secondary", "warm", "muted", "ink"})
_OBJECT_KEYS = {
    "id", "type", "name", "parent", "info", "color", "opacity", "pos", "rot", "size", "scale", "pivot",
    "count", "path", "radius", "smooth", "closed", "flow", "dots", "flowColor", "curve", "surface", "thickness",
    "material", "position", "rotation", "label", "shape", "points", "marker", "markerSize",
}
_TOP = {"kind", "goal", "title", "guide", "duration", "camera", "controls", "vars", "objects", "readings", "cues"}


def plain(value: object, limit: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > limit or _FORBIDDEN.search(value):
        raise ValueError("图解文字无效或过长")
    return " ".join(value.split())


def _items(value: object, count: int, minimum: int = 0) -> list:
    if not isinstance(value, list) or not minimum <= len(value) <= count:
        raise ValueError("图解所需的列表长度不合适")
    return value


def _fields(item: object, keys: set[str]) -> Spec:
    if not isinstance(item, dict) or item.keys() - keys:
        raise ValueError("场景中出现了协议外的字段")
    return item


def _color(value: object) -> str:
    if isinstance(value, str) and value in _COLOR_ROLES:
        return value
    if not isinstance(value, str) or not re.fullmatch(r"#?(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})", value):
        raise ValueError("颜色应为主题角色或十六进制数")
    hexcode = value.lstrip("#")
    return "#" + ("".join(c*2 for c in hexcode) if len(hexcode) == 3 else hexcode)


def _control(item: object) -> Spec:
    raw = _fields(item, {"key", "label", "unit", "min", "max", "initial", "value", "step", "hint", "default", "options", "range"})
    if "options" in raw:
        options = [plain(v, 32) for v in _items(raw["options"], 16, 2)]
        if len(options) != len(set(options)):
            raise ValueError("参数选项重复")
        raw = {**raw, "min": 0, "max": len(options)-1, "step": 1,
               "initial": number(raw.get("initial", 0), 0, len(options)-1, integer=True)}
    lo, hi = number(raw.get("min")), number(raw.get("max"))
    if hi-lo < .000001:
        raise ValueError("参数上下界过窄")
    step = number(raw.get("step", (hi-lo)/100), 1e-10, hi-lo)
    initial = number(raw.get("initial", raw.get("value", raw.get("default", (lo+hi)/2))), lo, hi)
    control = dict(key=symbol(raw.get("key")), label=plain(raw.get("label"), 32), min=lo, max=hi, step=step, initial=initial)
    for name, limit in (("unit", 20), ("hint", 100)):
        if raw.get(name):
            control[name] = plain(raw[name], limit)
    if "range" in raw:
        if raw["range"] != "series" or "options" in raw:
            raise ValueError("动态范围只适用于数值控件")
        control["range"] = "series"
    if "options" in raw:
        control["options"] = options
    return control


def _order(rows: dict, refs: dict[str, set[str]], known: set[str]) -> list[str]:
    """按依赖顺序展开变量和父子层级。输入顺序不影响引用，环路无效。"""
    todo = list(rows)
    order = []
    while todo:
        ready = [key for key in todo if refs[key] <= known]
        if not ready:
            raise ValueError("名称未定义、重复，或存在循环依赖")
        order.extend(ready)
        known.update(ready)
        todo = [key for key in todo if key not in known]
    return order


def _vector(c: Compiler, value: object, uniform: bool = False) -> list[Scalar]:
    if uniform and not isinstance(value, list):
        value = [value]*3
    return [c.scalar(entry) for entry in _items(value, 3, 3)]


def _shape(c: Compiler, raw: object, index: int) -> Spec:
    raw = _fields(raw, _OBJECT_KEYS)
    kind = raw.get("type", raw.get("shape"))
    if not isinstance(kind, str):
        raise ValueError("需要几何体类型")
    kind = {"ring": "torus", "ellipsoid": "sphere", "cube": "box", "line": "tube"}.get(kind, kind)
    if kind not in SHAPES:
        raise ValueError("不支持该几何体")
    item = dict(
        type=kind, id=symbol(raw.get("id", f"o{index}"), variable=False),
        color=_color(raw.get("color", "auto")),
        pos=_vector(c, raw.get("pos", raw.get("position", [0]*3))),
        rot=_vector(c, raw.get("rot", raw.get("rotation", [0]*3))),
        size=_vector(c, raw.get("size", 1), True),
        scale=_vector(c, raw.get("scale", 1), True),
        pivot=_vector(c, raw.get("pivot", [0]*3)),
        opacity=c.scalar(raw.get("opacity", 1)),
        count=c.scalar(raw.get("count", 1)),
    )
    if raw.get("parent"):
        item["parent"] = symbol(raw["parent"], variable=False)
    if name := raw.get("name", raw.get("label")):
        item["name"] = plain(name, 36)
    if raw.get("info"):
        item["info"] = plain(raw["info"], 168)
    if "material" in raw:
        if raw["material"] not in ("matte", "metal", "glass", "glow"):
            raise ValueError("材质无效")
        item["material"] = raw["material"]
        if raw["material"] == "glass" and "opacity" not in raw:
            item["opacity"] = .28
    if kind == "torus":
        item["thickness"] = number(raw.get("thickness", .11), .005, .98)
    if kind in _LINE:
        if "curve" in raw:
            item["curve"] = _vector(c, raw["curve"])
        else:
            points = _items(raw.get("path", raw.get("points")), 48, 2)
            item["path"] = [_vector(c, point) for point in points]
        for option in ("closed", "smooth"):
            if type(raw.get(option, False)) is not bool:
                raise ValueError("路径标记无效")
            item[option] = raw.get(option, False)
        item["radius"] = c.scalar(raw.get("radius", .055))
        if "flow" in raw:
            item["flow"] = c.scalar(raw["flow"])
            item["dots"] = int(number(raw.get("dots", 10), 1, 48, integer=True))
            item["flowColor"] = _color(raw.get("flowColor", "auto"))
            if raw.get("marker", "sphere") not in ("sphere", "box", "cylinder", "cone"):
                raise ValueError("路径上的几何体无效")
            item["marker"] = raw.get("marker", "sphere")
            if "markerSize" in raw:
                item["markerSize"] = _vector(c, raw["markerSize"], True)
    elif kind == "surface":
        item["surface"] = _vector(c, raw.get("surface"))
    elif "radius" in raw and "size" not in raw and kind == "sphere":
        item["size"] = [c.scalar("2*(" + str(raw["radius"]) + ")")]*3
    return item


def _motion_fields(item: Spec):
    for field in ("pos", "rot", "pivot", "size", "scale"):
        yield field, item[field]
    yield "count", [item["count"]]
    for field in ("curve", "surface", "markerSize"):
        if field in item:
            yield field, item[field]
    if "path" in item:
        yield "path", [x for point in item["path"] for x in point]
    for field in ("radius", "flow"):
        if field in item:
            yield field, [item[field]]


def _check_motion(items: list[Spec], controls: list[Spec], formulas: dict[str, Scalar], c: Compiler, duration: Number,
                  *, stored: bool, logic=None):
    """确认默认值下存在随时间变化的几何量，并且滑杆能改变模型。拒绝仅相机、字幕、空组或恒定 t*0。"""
    keys = {control["key"] for control in controls}
    defaults = {control["key"]: control["initial"] for control in controls}
    deps = {k: {k} for k in keys | _TIME}
    if logic:
        from domain.machine import execute, signals
        live = set(signals(logic))
        deps.update({k: {k} for k in live})
    for name, value in formulas.items():
        deps[name] = set().union(*(deps[k] for k in c.references([value])))
    used = set()
    geometry = []
    named = False
    parents = {it.get("parent") for it in items if it["type"] != "group"}
    for it in reversed(items):
        if it["id"] in parents:
            parents.add(it.get("parent"))
    shapes = 0
    operations = 0
    for it in items:
        if it["type"] == "group" and it["id"] not in parents:
            continue
        named |= bool(it.get("name"))
        if it["type"] != "group":
            shapes += 1
        for field, values in [*_motion_fields(it), ("opacity", [it["opacity"]])]:
            refs = c.references(values)
            shared = set(deps) | (_COPY if field != "count" else set())
            if field in ("surface", "curve", "radius"):
                shared.add("u")
            if field == "surface":
                shared.add("v")
            if not refs <= shared:
                raise ValueError("几何体公式引用了未知变量")
            weight = 625 if field == "surface" else 80 if field in ("curve", "radius") else 1
            operations += weight * sum(len(c.programs[v]) for v in values if isinstance(v, str))
            linked = set().union(*(deps.get(k, set()) for k in refs))
            if field != "opacity":
                used.update(keys & linked)
                if linked & (_TIME | keys) or logic and linked & live:
                    geometry.append((field, values, it))
    if not named or shapes < 1:
        raise ValueError("场景缺少可点选的实体或标注")
    if operations > 100000:
        raise ValueError("单帧计算超出预算")
    if logic:
        visual = c.references([v for _, values, _ in geometry for v in values])
        connected = set().union(*(deps.get(k, set()) for k in visual))
        if logic.get("probes") and not stored:
            # 由真实几何的依赖反查，不能拿一对和画面无关的量判分。
            from domain.probes import check_geometry
            check_geometry(logic, connected)
        if not any(deps.get(k, set()) & live for k in visual):
            raise ValueError("模型没有把运行状态绑定到画面")
    elif not keys & used or not geometry:
        raise ValueError("模型没有把调节器连到三维结构或运动")

    def environment(t: float, params: dict):
        env = {**params, "t": t, "p": t/duration}
        for k, expr in formulas.items():
            env[k] = c.calculate(expr, env)
        return env

    def sample(t: float, params: dict):
        env = environment(t, params)
        counts = {}
        instances = 0
        for obj in items:
            count = max(0, math.floor(c.calculate(obj["count"], env) + .5))
            if count > 96 or (obj["type"] == "group" and count != 1):
                raise ValueError("几何体的重复次数不适用")
            counts[obj["id"]] = count
            instances += count * (1 + obj.get("dots", 0))
        if instances > 720:
            raise ValueError("场景实例太多")
        # 与播放器一致，子部件的可见度取自身和全部上级的乘积。
        # 旧存档沿用保存时的验收口径，避免恢复时移走原有滑杆或丢失参数。
        opacity: dict[str, float] = {}
        visible: dict[str, list[int]] = {}
        for obj in items:
            key = obj["id"]
            n = counts[key]
            if not n or obj["type"] == "group" and key not in parents:
                continue
            upper = 1.0 if stored else opacity.get(obj.get("parent"), 1.0)
            shown = []
            for i in ([0, n-1] if n > 1 else [0]):
                env.update(i=i, n=n)
                weight = min(1.0, max(0.0, c.calculate(obj["opacity"], env))) * upper
                if key in parents:
                    opacity[key] = weight
                if weight > .001:
                    shown.append(i)
            if shown:
                visible[key] = shown
        if not stored:
            # 只移动一个所有子件都隐藏的组也不会产生可观察的运动。
            contributing = {obj["id"] for obj in items if obj["type"] != "group" and obj["id"] in visible}
            for obj in reversed(items):
                if obj["id"] in contributing and "parent" in obj:
                    contributing.add(obj["parent"])
                elif obj["type"] == "group" and obj["id"] not in contributing:
                    visible.pop(obj["id"], None)
        snapshot = []
        for field, values, obj in geometry:
            n = counts[obj["id"]]
            for i in visible.get(obj["id"], ()):
                env.update(i=i, n=n)
                for u in ([.21, .63] if field in ("surface", "curve", "radius") else [.5]):
                    env.update(u=u, v=.37)
                    for v in values:
                        value = c.calculate(v, env)
                        if field == "count":
                            value = n
                        elif field == "flow":
                            value %= 1
                        elif field == "rot":
                            value %= 360
                        snapshot.append(round(value, 7))
        return snapshot

    try:
        # 分步动画可能到最后一步才分叉。调参和播放共用同一组采样时刻，覆盖末帧。
        if logic:
            events = execute(logic, defaults)
            if not stored and logic.get("series"):
                check_binding(items, c, environment, events[0][1], _motion_fields)
            for index, (_, start, end) in enumerate(events):
                sample(duration * index / len(events), start)
                sample(duration * (index + 1) / len(events), end)
            return keys
        times = [p * duration for p in (0., .031, .113, .271, .453, .692, .898, .98, 1.)]
        samples = [sample(t, defaults) for t in times]
        if not any(s and s != samples[0] for s in samples[1:]):
            raise ValueError("模型返回了静态结构，无法播放运动")
        active = set()
        for control in controls:
            key = control["key"]
            if key not in used:
                continue
            for val in (control["min"], control["max"], (control["min"]+control["max"])/2):
                if val == defaults[key]:
                    continue
                changed = {**defaults, key: val}
                for t, baseline in zip(times, samples):
                    other = sample(t, changed)
                    if other and other != baseline:
                        active.add(key)
                        break
                if key in active:
                    break
        if not active:
            raise ValueError("调节器没有改变可见运动或结构")
        return active
    except (ArithmeticError, KeyError) as error:
        raise ValueError("图解在工作范围内无法计算") from error


def normalize_scene(raw: Spec, *, stored: bool = False, logic=None) -> Spec:
    if stored:
        # 从数据库恢复时重新编译。任何持久化的指令表都不直接采用。
        raw = {key: value for key, value in raw.items() if key != "programs"}
    _fields(raw, _TOP)
    duration = number(raw.get("duration", 12), 1, 180)
    camera = [number(angle, -360, 360) for angle in _items(raw.get("camera", [-16, 12]), 2, 2)]
    minimum = 0 if logic and logic.get("series") else 1
    controls = [_control(obj) for obj in _items(raw.get("controls", []), 6, minimum)]
    if minimum and any("range" in c for c in controls):
        raise ValueError("动态范围需要可编辑数列")
    keys = {control["key"] for control in controls}
    if len(keys) != len(controls):
        raise ValueError("调节器名称重复")
    if logic:
        from domain.machine import signals
        keys.update(signals(logic))
    c = Compiler(series=bool(logic and logic.get("series")))
    variables = raw.get("vars", {})
    if not isinstance(variables, dict) or len(variables) > (38 if stored else 32) or variables.keys() & keys:
        raise ValueError("变量表不正确")
    expressions = {symbol(key): c.scalar(val) for key, val in variables.items()}
    order = _order(expressions, {k: c.references([v]) for k, v in expressions.items()}, keys | _TIME)
    formulas = {key: expressions[key] for key in order}
    items = []
    for i, value in enumerate(_items(raw.get("objects"), 72, 1)):
        try:
            items.append(_shape(c, collection(value, c.series), i))
        except ValueError as error:
            raise ValueError(f"objects[{i}] · {error}") from error
    if c.series:
        bind_legacy(items, logic["series"], c)
    by_id = {it["id"]: it for it in items}
    if len(by_id) != len(items):
        raise ValueError("部件编号重复")
    order = _order(by_id, {k: {it["parent"]} if "parent" in it else set() for k, it in by_id.items()}, set())
    items = [by_id[key] for key in order]
    parents = {obj["parent"] for obj in items if "parent" in obj}
    if any(it["id"] in parents and it["count"] != 1 for it in items):
        raise ValueError("重复的几何体不能再包含子物体")
    readings = []
    for row in _items(raw.get("readings", []), 5):
        _fields(row, {"label", "unit", "value"})
        value = c.scalar(row.get("value"))
        if not c.references([value]) <= keys | _TIME | formulas.keys():
            raise ValueError("读数包含未定义的变量")
        name = plain(row.get("label"), 32)
        readings.append(dict(label=name, value=value, unit=plain(row["unit"], 20) if row.get("unit") else ""))
    cues = []
    for row in _items(raw.get("cues", []), 12):
        _fields(row, {"at", "text"})
        cues.append(dict(at=number(row.get("at"), 0, duration), text=plain(row.get("text"), 128)))
    cues.sort(key=lambda x: x["at"])
    active = _check_motion(items, controls, formulas, c, duration, stored=stored, logic=logic)
    # 无效滑杆不显示，作为常数保留，确保其他表达式引用仍有效。
    constants = {it["key"]: it["initial"] for it in controls if it["key"] not in active}
    return dict(kind="scene", title=plain(raw.get("title") or raw.get("goal"), 80),
                goal=plain(raw.get("goal") or raw.get("title"), 160), guide=plain(raw.get("guide"), 200),
                duration=duration, camera=camera, controls=[it for it in controls if it["key"] in active],
                vars={**constants, **formulas}, objects=items, readings=readings, cues=cues, programs=c.programs)
