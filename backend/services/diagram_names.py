"""隔离模型声明的变量和绘图引擎保留字。只处理未编译的声明和已知引用位置。"""
import re
from copy import deepcopy

from domain.casewalk import WalkError
from domain.scene_math import FUNCS, SPECIAL

_NAME = re.compile(r"(?<!\w)[a-zA-Z]\w*(?!\w|\s*\()")
_SLOT = re.compile(r"\{(after\.)?(\w+)\}")
_BUILTIN = SPECIAL | set(FUNCS) | {"gt", "lt", "le", "ge", "eq", "ne", "neg"}


def bind_names(drawing: dict, mel: dict) -> tuple[dict, dict]:
    logic = drawing.get("logic")
    if not isinstance(logic, dict):
        return drawing, mel
    controls = drawing.get("controls", [])
    tables = [logic.get("state", {}), logic.get("derive", {}), drawing.get("vars", {})]
    if not isinstance(controls, list) or not all(isinstance(t, dict) for t in tables):
        return drawing, mel
    names = [c["key"] for c in controls if isinstance(c, dict) and isinstance(c.get("key"), str)]
    names.extend(key for table in tables for key in table)
    clashes = set(names) & _BUILTIN
    if not clashes:
        return drawing, mel
    if len(names) != len(set(names)):
        raise WalkError("控件、状态与派生量存在重复声明")
    aliases = {}
    for key in sorted(clashes):
        name = "input_" + key
        while name in names or name in aliases.values():
            name += "_"
        aliases[key] = name

    def rename(k):
        return aliases.get(k, k) if isinstance(k, str) else k

    def expr(v, local=()):
        if isinstance(v, list):
            return [expr(x, local) for x in v]
        if not isinstance(v, str):
            return v
        def replace(match):
            key = match[0]
            if key in aliases and key in local:
                raise WalkError("场景公式同时使用同名内置坐标和状态，无法确定含义")
            return rename(key)
        return _NAME.sub(replace, v)

    def table(row, field, local=()):
        if isinstance(row.get(field), dict):
            row[field] = {rename(k):expr(v, local) for k,v in row[field].items()}

    def rows(record, field):
        data = record.get(field)
        return [r for r in data if isinstance(r, dict)] if isinstance(data, list) else []

    drawing, mel = deepcopy((drawing, mel))
    logic = drawing["logic"]
    for control in rows(drawing, "controls"):
        if "key" in control:
            control["key"] = rename(control["key"])
    for name in ("state", "derive", "update"):
        table(logic, name)
    if "trace" in logic:
        logic["trace"] = rename(logic["trace"])
    if isinstance(logic.get("markers"), dict):
        logic["markers"] = {rename(k):v for k,v in logic["markers"].items()}
    for rule in rows(logic, "rules"):
        table(rule, "set")
        for k in ("when", "write", "swap"):
            if k in rule:
                rule[k] = expr(rule[k])
    for probe in rows(logic, "probes"):
        for k in ("left", "right", "drag"):
            if k in probe:
                probe[k] = rename(probe[k])
        table(probe, "inputs")
    table(drawing, "vars", {"t","p"})
    for reading in rows(drawing, "readings"):
        if "value" in reading:
            reading["value"] = expr(reading["value"], {"t","p"})
    for obj in rows(drawing, "objects"):
        for k in ("pos","position","rot","rotation","scale","size","pivot","curve","path","points",
                  "radius","markerSize","flow","opacity","count","surface","height","pieces"):
            local = {"t","p"}
            if k != "count" and ("count" in obj or "repeat" in obj):
                local.update(("i","n"))
            if k in ("curve","surface","radius"):
                local.update(("u","v"))
            if k in obj:
                obj[k] = expr(obj[k], local)
    rules = mel.get("rules")
    for row in [mel, *(rules.values() if isinstance(rules, dict) else ())]:
        if isinstance(row, dict):
            for k in ("given","aim","title","clue","why","reason","result","otherwise"):
                if isinstance(row.get(k), str):
                    row[k] = _SLOT.sub(lambda m: "{" + (m[1] or "") + rename(m[2]) + "}", row[k])
    return drawing, mel
