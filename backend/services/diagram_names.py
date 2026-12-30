"""隔离模型声明的名字和绘图引擎保留字。只处理未编译的声明和已知引用位置。"""
import re
from copy import deepcopy
from dataclasses import dataclass, field

from domain.scene_math import FUNCS, SPECIAL, symbol

_NAME = re.compile(r"(?<!\w)[^\W\d]\w*(?!\w|\s*\()")
_SLOT = re.compile(r"\{(after\.)?(\w+)\}")
_BUILTIN = SPECIAL | set(FUNCS) | {"gt", "lt", "le", "ge", "eq", "ne", "neg"}
_RUNTIME = {"length", "tick", "series", "after", "at"}
_FORMULAS = ("pos", "position", "rot", "rotation", "scale", "size", "pivot", "curve", "path", "points",
             "radius", "markerSize", "flow", "opacity", "count", "surface", "height", "pieces")


@dataclass
class Names:
    """画面和随后到达的讲解共用一份改名表。"""
    variables: dict[str, str] = field(default_factory=dict)
    objects: dict[str, str] = field(default_factory=dict)
    rules: dict[str, str] = field(default_factory=dict)

    def __len__(self) -> int:
        return len(self.variables) + len(self.objects) + len(self.rules)

    def story(self, mel: dict) -> dict:
        """讲解里的占位符、部件和规则编号跟着画面一起改。"""
        if not self or not isinstance(mel, dict):
            return mel
        mel = deepcopy(mel)
        rules = mel.get("rules")
        if isinstance(rules, dict):
            mel["rules"] = {self.rules.get(k, k): v for k, v in rules.items()}
            rules = list(mel["rules"].values())
        for row in [mel, *(rules or ()), *(mel.get("steps") if isinstance(mel.get("steps"), list) else ())]:
            if not isinstance(row, dict):
                continue
            for k, text in row.items():
                if isinstance(text, str):
                    row[k] = _SLOT.sub(lambda m: "{" + (m[1] or "") + self.variables.get(m[2], m[2]) + "}", text)
            if isinstance(row.get("focus"), list):
                row["focus"] = [self.objects.get(k, k) if isinstance(k, str) else k for k in row["focus"]]
        return mel


def _alias(keys: list, usable, prefix: str) -> dict[str, str]:
    taken, result = set(keys), {}
    for key in dict.fromkeys(keys):
        if usable(key):
            continue
        plain = re.sub(r"[^a-zA-Z0-9_]", "", key)[:20]
        name = prefix + plain if plain else prefix + "v"
        while name in taken or name in result.values():
            name += "_"
        result[key] = name
    return result


def _rows(record: dict, name: str) -> list[dict]:
    data = record.get(name)
    return [r for r in data if isinstance(r, dict)] if isinstance(data, list) else []


def _valid(key: str, *, variable: bool, reserved: set[str]) -> bool:
    try:
        return key not in reserved and symbol(key, variable=variable) == key
    except ValueError:
        return False


def tidy_names(drawing: dict) -> tuple[dict, Names]:
    """不合规则或撞上保留字的名字统一换掉。同名的内置坐标仍按坐标理解。"""
    drawing = deepcopy(drawing)
    logic = drawing["logic"] if isinstance(drawing.get("logic"), dict) else {}
    tables = [(logic, "state"), (logic, "derive"), (drawing, "vars")]
    declared = [c["key"] for c in _rows(drawing, "controls") if isinstance(c.get("key"), str)]
    declared += [k for owner, name in tables if isinstance(owner.get(name), dict) for k in owner[name]]
    reserved = _BUILTIN | (_RUNTIME if logic else set())
    names = Names(variables=_alias(declared, lambda k: _valid(k, variable=True, reserved=reserved), "input_"),
                  objects=_alias([o["id"] for o in _rows(drawing, "objects") if isinstance(o.get("id"), str)],
                                 lambda k: _valid(k, variable=False, reserved=set()), "part_"),
                  rules=_alias([r["id"] for r in _rows(logic, "rules") if isinstance(r.get("id"), str)],
                               lambda k: _valid(k, variable=False, reserved=set()), "rule_"))
    if not names:
        return drawing, names

    def rename(k):
        return names.variables.get(k, k) if isinstance(k, str) else k

    def expr(v, local=()):
        if isinstance(v, list):
            return [expr(x, local) for x in v]
        if not isinstance(v, str):
            return v
        return _NAME.sub(lambda m: m[0] if m[0] in local else rename(m[0]), v)

    def table(row, name, local=()):
        if isinstance(row.get(name), dict):
            row[name] = {rename(k): expr(v, local) for k, v in row[name].items()}

    for control in _rows(drawing, "controls"):
        if "key" in control:
            control["key"] = rename(control["key"])
    for name in ("state", "derive", "update"):
        table(logic, name)
    if "trace" in logic:
        logic["trace"] = rename(logic["trace"])
    if isinstance(logic.get("markers"), dict):
        logic["markers"] = {rename(k): v for k, v in logic["markers"].items()}
    for rule in _rows(logic, "rules"):
        if isinstance(rule.get("id"), str):
            rule["id"] = names.rules.get(rule["id"], rule["id"])
        table(rule, "set")
        for k in ("when", "write", "swap"):
            if k in rule:
                rule[k] = expr(rule[k])
    table(drawing, "vars", {"t", "p"})
    for reading in _rows(drawing, "readings"):
        if "value" in reading:
            reading["value"] = expr(reading["value"], {"t", "p"})
    for obj in _rows(drawing, "objects"):
        for k in ("id", "parent"):
            if isinstance(obj.get(k), str):
                obj[k] = names.objects.get(obj[k], obj[k])
        for k in _FORMULAS:
            local = {"t", "p"}
            if k != "count" and ("count" in obj or "repeat" in obj):
                local.update(("i", "n"))
            if k in ("curve", "surface", "radius"):
                local.update(("u", "v"))
            if k in obj:
                obj[k] = expr(obj[k], local)
    return drawing, names


def bind_names(drawing: dict, mel: dict) -> tuple[dict, dict]:
    drawing, names = tidy_names(drawing)
    return drawing, names.story(mel)
