"""把规则补成能算、会停。缺停止条件就先演示到走得到的地方，算不了的滑杆两端往里收。"""
import json
import re
from dataclasses import dataclass, field

from domain.iteration import compile_trace
from domain.machine import MachineBlocked, execute, normalize_logic
from domain.scene_math import Compiler
from services.figure_words import BAD, Fixes, rows, words

_FIELDS = {"state", "derive", "rules", "series", "ordered", "markers"}
_LOST = {"missing_stop", "limit", "cycle", "stall", "gap"}
AUTO = ("autoStop", "autoEnd")
_SHOWN = 24


@dataclass
class Ready:
    logic: dict
    controls: list[dict]
    nodes: list = field(default_factory=list)
    edges: list = field(default_factory=list)


def _expression(value: object, series: bool) -> bool:
    try:
        Compiler(series=series).scalar(int(value) if type(value) is bool else value)
        return True
    except BAD:
        return False


def _table(value: object, series: bool, skip=()) -> dict:
    source = value if isinstance(value, dict) else {}
    return {k: v for k, v in list(source.items())[:20] if k not in skip and _expression(v, series)}


def _rules(source: object, state: dict, series: bool) -> list[dict]:
    if isinstance(source, dict):
        source = [{"id": k, **v} for k, v in source.items() if isinstance(v, dict)]
    result, seen = [], set()
    for i, raw in enumerate(rows(source)[:18]):
        if not isinstance(raw, dict):
            continue
        rule = {"id": raw.get("id") if isinstance(raw.get("id"), str) else f"rule{i + 1}"}
        if rule["id"] in seen or rule["id"] in AUTO:
            continue
        seen.add(rule["id"])
        when = raw.get("when", 1)
        if not _expression(when, series):
            raise ValueError("规则条件写错了")
        rule["when"] = when
        rule["set"] = {k: v for k, v in _table(raw.get("set"), series).items() if k in state}
        for op in ("swap", "write"):
            pair = raw.get(op)
            if series and isinstance(pair, list) and len(pair) == 2 and all(_expression(v, series) for v in pair):
                rule[op] = pair
                break
        if type(raw.get("repeat")) in (int, float):
            rule["repeat"] = max(1, min(64, int(raw["repeat"])))
        if raw.get("presentation") in ("motion", "step"):
            rule["presentation"] = raw["presentation"]
        if type(raw.get("node")) is int:
            rule["node"] = raw["node"]
        # 什么都不改又不等时间的规则，本来就是终点。
        idle = not rule["set"] and not {"swap", "write"} & rule.keys() and "tick" not in str(when)
        rule["stop"] = raw.get("stop") is True or idle
        result.append(rule)
    return result


def _mentions(key: str, *sources: object) -> bool:
    return re.search(rf"(?<!\w){re.escape(key)}(?!\w)", json.dumps(sources, ensure_ascii=False)) is not None


def _defaults(controls: list[dict]) -> dict:
    return {c["key"]: c["initial"] for c in controls}


def _stopped(logic: dict, tick: int | None) -> dict:
    """tick 给出时最多走到那里，不给时只在没有规则可走时停下。"""
    rules = [r for r in logic["rules"] if r["id"] not in AUTO]
    if tick is not None:
        rules = [{"id": AUTO[0], "when": f"tick>={tick}", "stop": True}, *rules]
    return {**logic, "rules": [*rules, {"id": AUTO[1], "when": 1, "stop": True}]}


def _reach(error: MachineBlocked, most: int) -> int:
    steps = error.details["steps"]
    if len(steps) > most:
        return max(1, int(steps[most]["before"]["tick"]))
    return max(1, int(error.details["current"].get("tick", most))) if steps else most


def _finish(logic: dict, controls: list[dict], fixes: Fixes) -> dict:
    """先保证初值能走完，再看滑杆两端。"""
    for _ in range(4):
        try:
            execute(normalize_logic(logic, controls), _defaults(controls))
            break
        except MachineBlocked as error:
            if error.kind not in _LOST:
                raise
            logic = _stopped(logic, None if error.kind == "gap" else _reach(error, _SHOWN))
            fixes["补停止条件"] += 1
    else:
        raise ValueError("规则停不下来")
    used = int(execute(normalize_logic(logic, controls), _defaults(controls))[-1][2]["tick"])
    for control in controls:
        for side in ("min", "max"):
            for _ in range(3):
                try:
                    execute(normalize_logic(logic, controls), {**_defaults(controls), control["key"]: control[side]})
                    break
                except MachineBlocked as error:
                    if error.kind not in _LOST:
                        raise
                    limit = None if error.kind == "gap" else max(used + 1, _reach(error, 80))
                    known = next((r["when"] for r in logic["rules"] if r["id"] == AUTO[0]), None)
                    logic = _stopped(logic, limit if limit is not None else int(known[6:]) if known else None)
                    fixes["补停止条件"] += 1
                except ValueError:
                    _shrink(logic, controls, control, side, fixes)
                    break
    compiled = normalize_logic(logic, controls)
    for control in controls:
        for side in ("min", "max"):
            execute(compiled, {**_defaults(controls), control["key"]: control[side]})
    return logic


def _shrink(logic: dict, controls: list[dict], control: dict, side: str, fixes: Fixes) -> None:
    if control.get("options"):
        raise ValueError("有的选项算不出结果")
    compiled, start, end = normalize_logic(logic, controls), control["initial"], control[side]
    for ratio in (.75, .5, .25, .1, 0):
        value = start + round((end - start) * ratio / control["step"]) * control["step"]
        try:
            execute(compiled, {**_defaults(controls), control["key"]: value})
        except ValueError:
            continue
        other = control["max" if side == "min" else "min"]
        if abs(value - other) < .000001:
            raise ValueError("滑杆没有可用范围")
        control[side] = value
        control["step"] = min(control["step"], control["max"] - control["min"])
        fixes["收窄滑杆"] += 1
        return
    raise ValueError("滑杆没有可用范围")


def _trace(logic: dict, controls: list[dict], constants: dict, fixes: Fixes) -> Ready:
    state = {**constants, **_table(logic.get("state"), False)}
    update = {k: v for k, v in _table(logic.get("update"), False).items() if k in state}
    steps = logic.get("steps")
    data = dict(state=state, derive=_table(logic.get("derive"), False), update=update,
                steps=max(1, min(31, int(steps))) if type(steps) in (int, float) else 10,
                trace=logic["trace"] if logic.get("trace") in update else next(iter(update)))
    while True:
        try:
            compile_trace(data, controls, stored=False)
            return Ready(data, controls)
        except BAD:
            for control in controls:
                rest = [c for c in controls if c is not control]
                fixed = {**data, "state": {control["key"]: control["initial"], **data["state"]}}
                try:
                    compile_trace(fixed, rest, stored=False)
                except BAD:
                    continue
                data, controls = fixed, rest
                fixes["固定滑杆"] += 1
                break
            else:
                raise


def _paths(logic: dict, controls: list[dict], graph: dict, fixes: Fixes) -> list:
    """规则走过的路要有连线，不然播放时会断开。"""
    edges, compiled = [list(e) for e in graph["edges"]], normalize_logic(logic, controls)
    at = {r["id"]: r.get("node", -1) for r in logic["rules"]}
    if any(not 0 <= n < len(graph["nodes"]) for n in at.values()):
        raise ValueError("有的规则没有对应节点")
    runs = [_defaults(controls), *({**_defaults(controls), c["key"]: c[side]} for c in controls for side in ("min", "max"))]
    for params in runs:
        route = [at[name] for name, _, _ in execute(compiled, params)]
        for a, b in zip(route, route[1:]):
            if a != b and [a, b] not in edges:
                edges.append([a, b])
                fixes["补连线"] += 1
    return edges


def mend_logic(raw: dict, kind: str, controls: list[dict], constants: dict, fixes: Fixes, graph: dict | None) -> Ready:
    source, controls = raw["logic"], [dict(c) for c in controls]
    if kind == "chart" and "trace" in source:
        return _trace(source, controls, constants, fixes)
    numbers = [v for v in rows(source.get("series") or (raw.get("values") if kind == "chart" else None))
               if type(v) in (int, float) and abs(v) <= 1e6][:32]
    series = bool(numbers)
    if kind == "chart" and not series:
        raise ValueError("序列图没有数列")
    names = {c["key"] for c in controls}
    state = {**{k: v for k, v in constants.items() if k not in names}, **_table(source.get("state"), series, names)}
    logic = dict(state=state, derive=_table(source.get("derive"), series, names | state.keys()),
                 rules=_rules(source.get("rules"), state, series))
    if series:
        logic["series"] = numbers
        logic["ordered"] = source.get("ordered") is True and numbers == sorted(numbers)
    marks = source.get("markers") if isinstance(source.get("markers"), dict) else {}
    logic["markers"] = {k: words(v, 16, k[:16]) for k, v in list(marks.items())[:5]
                        if k in names | state.keys() | logic["derive"].keys()}
    kept = []
    for control in controls:
        key = control["key"]
        if not _mentions(key, logic["state"], logic["derive"], logic["rules"]) and key not in logic["markers"]:
            # 只影响画面的滑杆借标记登记用途，哪里都没用到的就不显示。
            if kind != "scene" or len(logic["markers"]) == 5 or not _mentions(
                    key, raw.get("objects"), raw.get("vars"), raw.get("readings")):
                fixes["去掉没用的滑杆"] += 1
                continue
            logic["markers"][key] = control["label"][:16]
        kept.append(control)
    if kind == "flow":
        # 流程的终点要落在真实节点上，停不下来就退回普通流程图，不另造终点。
        execute(normalize_logic(logic, kept), _defaults(kept))
        return Ready(logic, kept, graph["nodes"], _paths(logic, kept, graph, fixes))
    return Ready(_finish(logic, kept, fixes), kept)


def without_logic(raw: dict, kind: str) -> tuple[dict, dict]:
    """规则救不回来时停在起点，返回没有规则的画面和起点数值。"""
    logic = raw["logic"]
    raw = {k: v for k, v in raw.items() if k != "logic"}
    if kind == "chart" and rows(logic.get("series")):
        raw.update(values=logic["series"], labels=[str(i + 1) for i in range(len(logic["series"]))])
    start = {"tick": 0, "length": len(rows(logic.get("series")))}
    return raw, {**start, **_table(logic.get("state"), False), **_table(logic.get("derive"), False)}
