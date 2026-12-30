"""三维画面逐个部件试画。写坏的属性只舍掉那一项，画不出来的部件单独去掉。"""
import re

from domain.casewalk import WalkError
from domain.graphic_parts import _ALLOWED as PART_FIELDS, expand_parts
from domain.scene_math import Compiler, number
from domain.scene_series import collection
from domain.scene_spec import _COLOR_ROLES, _OBJECT_KEYS, _motion_fields, _order, _shape, normalize_scene
from services.figure_words import BAD, Fixes, rows, words

_BONES = ("id", "type", "shape", "name", "label", "info", "parent", "color", "path", "points", "curve", "surface",
          "repeat", "height")


def _flat(items: list, parent: str | None = None, depth: int = 0) -> list:
    """有的模型把子部件嵌在上级里，摊平后按编号挂回去。"""
    result = []
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        inner = item.get("children", item.get("objects"))
        item = {k: v for k, v in item.items() if k not in ("children", "objects") and v is not None}
        if parent and "parent" not in item:
            item["parent"] = parent
        if isinstance(inner, list) and depth < 6:
            if not isinstance(item.get("id"), str):
                item["id"] = f"{parent or 'group'}_{i}"[:28]
            if "type" not in item and "shape" not in item and "part" not in item:
                item["type"] = "group"
            result += [item, *_flat(inner, item["id"], depth + 1)]
        else:
            result.append(item)
    return result


def expanded(raw: dict, parts: dict, fixes: Fixes) -> dict:
    objects = []
    for item in _flat(rows(raw.get("objects"))):
        if "part" in item:
            item = {k: v for k, v in item.items() if k in PART_FIELDS}
            part = parts.get(item["part"]) if isinstance(item["part"], str) else None
            if not part:
                fixes["去掉部件"] += 1
                continue
            if "pieces" in item and not part.get("adjustable"):
                del item["pieces"]
        objects.append(item)
    while True:
        try:
            return expand_parts({**raw, "kind": "scene", "objects": objects}, parts)
        except BAD:
            # 只有组合部件会在这里出错。先去掉重复数，再从后往前舍掉。
            if loose := next((o for o in objects if "pieces" in o), None):
                del loose["pieces"]
                continue
            last = next((i for i in range(len(objects) - 1, -1, -1) if "part" in objects[i]), None)
            if last is None:
                raise
            objects.pop(last)
            fixes["去掉部件"] += 1


def _variables(raw: dict, constants: dict, known: set[str], series: bool, fixes: Fixes) -> dict:
    source = {**(raw.get("vars") if isinstance(raw.get("vars"), dict) else {}), **constants}
    compiler, refs = Compiler(series=series), {}
    for key, value in list(source.items())[:32]:
        try:
            if key not in known:
                refs[key] = compiler.references([compiler.scalar(value)])
        except BAD:
            pass
    while lost := [k for k, need in refs.items() if not need <= known | refs.keys()]:
        for key in lost:
            del refs[key]
    try:
        _order(refs, refs, set(known))
    except ValueError:
        refs = {k: need for k, need in refs.items() if need <= known}
    fixes["去掉公式"] += len(source.keys() - known - refs.keys())
    return {k: source[k] for k in refs}


def _fits(item: dict, known: set[str], series: bool) -> bool:
    try:
        compiler = Compiler(series=series)
        shape = _shape(compiler, collection(item, series), 0)
        for name, values in [*_motion_fields(shape), ("opacity", [shape["opacity"]])]:
            local = known | (set() if name == "count" else {"i", "n"})
            if name in ("surface", "curve", "radius"):
                local = local | {"u"}
            if name == "surface":
                local = local | {"v"}
            if not compiler.references(values) <= local:
                return False
        return True
    except BAD:
        return False


def _object(item: dict, known: set[str], series: bool, index: int, fixes: Fixes) -> dict | None:
    item = {k: v for k, v in item.items() if k in _OBJECT_KEYS | {"repeat", "height"}}
    item.setdefault("id", f"o{index}")
    for name, limit in (("name", 36), ("label", 36), ("info", 168)):
        if name in item and not (item := {**item, name: words(item[name], limit)})[name]:
            del item[name]
    color = item.get("color")
    if color is not None and color not in _COLOR_ROLES and not re.fullmatch(r"#?(?:[0-9A-Fa-f]{3}){1,2}", str(color)):
        del item["color"]
    if type(item.get("count")) in (int, float):
        item["count"] = max(0, min(72, int(item["count"])))
    if _fits(item, known, series):
        return item
    bones = {k: item[k] for k in _BONES if k in item}
    if not _fits(bones, known, series):
        return None
    # 从能画的骨架往回加，哪一项加不上就只舍掉那一项。
    for key, value in item.items():
        if key not in bones and _fits({**bones, key: value}, known, series):
            bones[key] = value
    fixes["去掉属性"] += 1
    return bones


def _bars(item: dict, numbers: list) -> dict:
    """数列直接当高度时按最大值缩放，免得柱子高出画面。"""
    top = max((abs(v) for v in numbers), default=0)
    return {**item, "height": f"value*{4 / top:.3g}"} if item.get("height") == "value" and top > 5 else item


def _hierarchy(items: list[dict]) -> list[dict]:
    unique, taken = [], {item["id"] for item in items}
    seen_ids: set[str] = set()
    for item in items:
        item = dict(item)
        if item["id"] in seen_ids:
            # 重名的部件另取编号，讲解里提到的仍指第一个。
            item["id"] = next(name for n in range(2, 99) if (name := f"{item['id'][:24]}_{n}") not in taken)
            taken.add(item["id"])
        seen_ids.add(item["id"])
        unique.append(item)
    parents = {o["id"]: o.get("parent") for o in unique}
    for item in unique:
        seen, at = {item["id"]}, item.get("parent")
        while at in parents and at not in seen:
            seen.add(at)
            at = parents[at]
        if at is not None:
            item.pop("parent", None)
            parents[item["id"]] = None
    used = {o.get("parent") for o in unique}
    return [{**o, "count": 1} if o["id"] in used and o.get("count", 1) != 1 else o for o in unique]


def _readings(raw: dict, known: set[str], series: bool, fixes: Fixes) -> list[dict]:
    result = []
    for row in rows(raw.get("readings"))[:5]:
        try:
            compiler = Compiler(series=series)
            if compiler.references([compiler.scalar(row["value"])]) <= known:
                result.append(dict(label=words(row.get("label"), 32, "读数"), value=row["value"],
                                   unit=words(row.get("unit"), 20)))
                continue
        except BAD:
            pass
        fixes["去掉读数"] += 1
    return result


def _solid(item: dict) -> bool:
    return item.get("type", item.get("shape")) != "group"


def mend_scene(raw: dict, logic: dict | None, controls: list[dict], constants: dict, fixes: Fixes) -> dict:
    """返回能通过正式校验的场景描述。logic 是已经编译好的规则。"""
    series = bool(logic and logic.get("series"))
    known = {c["key"] for c in controls} | {"t", "p"}
    if logic:
        from domain.machine import signals
        known |= set(signals(logic))
    variables = _variables(raw, constants, known, series, fixes)
    known |= variables.keys()
    source = rows(raw.get("objects"))
    numbers = logic["series"] if series else []
    objects = _hierarchy([_bars(o, numbers) for i, item in enumerate(source) if isinstance(item, dict)
                          and (o := _object(item, known, series, i, fixes))])[:72]
    try:
        duration = min(60, max(3, number(raw.get("duration", 12), 0, 1e6)))
    except ValueError:
        duration = 12
    camera = raw.get("camera")
    if not isinstance(camera, list) or len(camera) != 2 or any(type(v) not in (int, float) or abs(v) > 360 for v in camera):
        camera = [-16, 12]
    data = dict(kind="scene", title=raw["title"], goal=raw["goal"], guide=raw["guide"], duration=duration, camera=camera,
                readings=_readings(raw, known, series, fixes))

    def draws(objects: list[dict], active: list[dict]) -> bool:
        frozen = {c["key"]: c["initial"] for c in controls if c not in active}
        try:
            normalize_scene({**data, "objects": objects, "controls": active, "vars": {**variables, **frozen}}, logic=logic)
            return True
        except BAD:
            return False

    good = controls
    if not draws(objects, controls):
        # 有规则时滑杆就是规则的输入，不能固定。没有规则时，先找出哪些部件连初值都算不出来。
        start = controls if logic else []
        if not draws(objects, start):
            by_id = {o["id"]: o for o in objects}

            def chain(item: dict) -> list[dict]:
                line = [item]
                while (parent := line[-1].get("parent")) in by_id:
                    line.append(by_id[parent])
                return line[::-1]
            objects = _hierarchy([o for o in objects if not _solid(o) or draws(chain(o), start)])
            while objects and not draws(objects, start):
                objects.pop()
        if not logic:
            good = []
            for control in controls:
                if draws(objects, [*good, control]):
                    good.append(control)
            fixes["固定滑杆"] += len(controls) - len(good)
            variables.update({c["key"]: c["initial"] for c in controls if c not in good})
    lost = len(source) - len(objects)
    if not any(_solid(o) for o in objects) or 2 * lost > len(source):
        raise WalkError("能画出来的部件太少")
    fixes["去掉部件"] += lost
    if not any(o.get("name") or o.get("label") for o in objects):
        next(o for o in objects if _solid(o))["name"] = words(raw["title"], 36, "主体")
    return {**data, "objects": objects, "controls": good, "vars": variables}
