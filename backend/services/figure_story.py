"""讲解一步一步地收。不合格的那一步单独去掉，整段都不行也不影响画面。"""
import json
from dataclasses import dataclass
from typing import Literal

from domain.casewalk import normalize_walk, scene_presence
from domain.figure_review import parameters
from domain.figure_specs import MAX_SPEC_BYTES, Spec
from domain.lesson import outgoing
from domain.machine import execute, make_walk, narration, signals
from domain.machine_walk import slots
from domain.probes import check_claims
from services.figure_mend import Drawn
from services.figure_words import BAD, rows, words

NOTE = "画面的结构、引用和公式已在本机核对。"
_TEXTS = (("title", 48), ("clue", 100), ("why", 200), ("result", 140), ("otherwise", 160))


@dataclass(frozen=True)
class Told:
    """spec 总能显示。complete 全部合格，partial 去掉了几步，none 只有画面。"""
    spec: Spec
    state: Literal["complete", "partial", "none"]
    skipped: int = 0


def _labels(spec: Spec) -> dict[str, str]:
    """规则讲解补空时，优先用图上已有的中文名。"""
    names = {r["value"]: r["label"] for r in spec.get("readings", []) if isinstance(r["value"], str)}
    names.update(spec["logic"]["markers"])
    names.update({c["key"]: c["label"] for c in spec["controls"]})
    if trace := spec["logic"].get("trace"):
        names.setdefault(trace, "当前值")
    return names


def _rules(spec: Spec, mel: Spec) -> Told:
    """每条规则都要有一行才能播放。没写好的句子留空，数值变化由运行结果直接写出。"""
    logic, labels = spec["logic"], _labels(spec)
    source = mel.get("rules")
    if isinstance(source, list):
        source = {r["id"]: r for r in source if isinstance(r, dict) and isinstance(r.get("id"), str)}
    source = source if isinstance(source, dict) else {}
    usable, objects = slots(spec, signals(logic)), {o["id"] for o in spec.get("objects", [])}
    defaults = {c["key"]: c["initial"] for c in spec["controls"]}
    runs = [execute(logic, defaults)]
    for c in spec["controls"]:
        for side in ("min", "max"):
            try:
                runs.append(execute(logic, {**defaults, c["key"]: c[side]}))
            except ValueError:
                continue

    def sentence(value: object, limit: int, name: str = "", field: str = "") -> str:
        try:
            text = usable(words(value, limit), limit)
        except BAD:
            return ""
        if name and field in ("clue", "why", "result"):
            blank = {r["id"]: dict.fromkeys(("clue", "why", "result"), "") for r in logic["rules"]}
            blank[name][field] = text
            try:
                for events in runs:
                    check_claims({"rules": blank}, events)
            except ValueError:
                return ""  # 和实际算出来的大小关系相反，这句不用。
        return text

    table, skipped = {}, 0
    for rule in logic["rules"]:
        raw = source.get(rule["id"])
        raw = raw if isinstance(raw, dict) else {}
        row = {k: sentence(raw.get(k), cap, rule["id"], k) for k, cap in _TEXTS}
        # 自动补的停止规则不是模型该写的，不算漏讲。
        skipped += not (row["why"] or row["result"]) and not rule["id"].startswith("auto")
        # 只写图上有中文名的量，不把内部变量名露给读者。
        changes = "，".join(f"{labels[k]}变为 {{after.{k}}}" for k in rule["set"] if k in labels)[:140]
        row["title"] = row["title"] or ("先演示到这里" if rule["id"] == "autoStop" else "结束" if rule["stop"] else "第 {after.tick} 步")
        row["clue"] = row["clue"] or "，".join(f"{labels[k]}为 {{{k}}}" for k in [k for k in logic["state"] if k in labels][:3])[:100]
        row["result"] = row["result"] or changes or ("到这里结束" if rule["stop"] else "进入下一步")
        if objects:
            row["focus"] = [k for k in dict.fromkeys(x for x in rows(raw.get("focus")) if isinstance(x, str)) if k in objects][:5]
        table[rule["id"]] = row
    raw = dict(given=sentence(mel.get("given"), 160) or spec["goal"], aim=sentence(mel.get("aim"), 110) or spec["goal"][:110],
               rules=table, brief=True, skipped=skipped)
    story = narration(spec, raw)
    walk = make_walk(spec, story, NOTE, defaults)
    state = "none" if skipped and skipped >= len(logic["rules"]) - sum(r["id"].startswith("auto") for r in logic["rules"]) \
        else "partial" if skipped else "complete"
    return Told({**spec, "narration": story, "walk": walk}, state, skipped)


def _focus(spec: Spec, value: object) -> list:
    if "objects" in spec:
        known = {o["id"] for o in spec["objects"]}
        return list(dict.fromkeys(k for k in rows(value) if isinstance(k, str) and k in known))[:5]
    return list(dict.fromkeys(k for k in rows(value) if type(k) is int and 0 <= k < len(spec["values"])))[:5]


def _node(spec: Spec, row: Spec) -> int | None:
    value = row.get("node", row.get("focus"))
    if isinstance(value, list):
        value = value[0] if value else None
    if isinstance(value, str) and value in spec["nodes"]:
        return spec["nodes"].index(value)
    return value if type(value) is int and 0 <= value < len(spec["nodes"]) else None


def _between(spec: Spec, start: int, end: int, used: set[int]) -> list[int] | None:
    """讲解跳过了中间节点时，沿真实连线找最短的一段，最多补三个。"""
    lines = [[start]]
    for _ in range(4):
        lines = [[*line, node] for line in lines for node in sorted(outgoing(spec, line[-1])) if node not in used and node not in line]
        if found := next((line for line in lines if line[-1] == end), None):
            return found[1:-1]
    return None


def _times(spec: Spec, steps: list[Spec]) -> None:
    """起始时间写乱了就平均分，不为此丢掉整段讲解。"""
    given = [s.pop("at") for s in steps]
    good = all(type(v) in (int, float) and 0 <= v < spec["duration"] for v in given) and all(
        a < b for a, b in zip(given, given[1:]))
    for i, step in enumerate(steps):
        step["at"] = (given[i] if i else 0) if good else round(spec["duration"] * i / len(steps), 3)


def _steps(spec: Spec, mel: Spec) -> Told:
    given = words(mel.get("given"), 160) or spec.get("goal") or spec["title"]
    source = [r for r in rows(mel.get("steps")) if isinstance(r, dict)][:32]
    steps: list[Spec] = []
    for row in source:
        why, result = words(row.get("why", row.get("reason")), 180), words(row.get("result"), 160)
        if len(why) < 2 or not result:
            continue
        step: Spec = {"why": why, "result": result}
        if "nodes" in spec:
            node = _node(spec, row)
            used = {s["node"] for s in steps}
            if node is None or node in used:
                continue
            gap = _between(spec, steps[-1]["node"], node, used) if steps else []
            if gap is None:
                continue
            steps += [{"node": n, "why": f"经过「{spec['nodes'][n]}」。", "result": steps[-1]["result"]} for n in gap]
            step["node"] = node
        else:
            step.update(title=words(row.get("title"), 56, f"第 {len(steps) + 1} 步"), focus=_focus(spec, row.get("focus")))
            if "objects" in spec:
                step["at"] = row.get("at")
            elif not step["focus"]:
                continue
        steps.append(step)
    if not steps:
        return Told(spec, "none", len(source))
    walk: Spec = dict(given=given, aim=words(mel.get("aim"), 100) or (spec.get("goal") or spec["title"])[:100],
                      review=NOTE, changes=[], steps=steps, brief=True, skipped=len(source) - len(steps))
    if "objects" in spec:
        walk["baseline"] = parameters(spec, {})
        _times(spec, steps)
        present = scene_presence(spec, walk["baseline"])
        for i, step in enumerate(steps):
            end = steps[i + 1]["at"] if i + 1 < len(steps) else spec["duration"]
            seen = set().union(*(present(step["at"] + r * (end - step["at"])) for r in (0, .25, .5, .75, .999)))
            step["focus"] = [k for k in step["focus"] if k in seen]
    # 依据就是上一步得到的结果，由本机接上，不要求模型逐字摘抄。
    before = given
    for step in steps:
        step["clue"], before = before, step["result"]
    result = {**spec, "walk": normalize_walk(spec, walk)}
    if len(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode()) > MAX_SPEC_BYTES:
        return Told(spec, "none", len(source))
    return Told(result, "partial" if walk["skipped"] else "complete", walk["skipped"])


def tell(drawn: Drawn, mel: object) -> Told:
    spec = {k: v for k, v in drawn.spec.items() if k not in ("walk", "narration", "lesson")}
    mel = drawn.names.story(mel) if isinstance(mel, dict) else {}
    write = _rules if "logic" in spec else _steps
    try:
        return write(spec, mel)
    except BAD:
        return write(spec, {})
