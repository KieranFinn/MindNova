"""把动态讲解模板与计算出的事件逐步对齐。只读已有轨迹，不重新运行模拟。"""
import re

from domain.scene_math import number
from domain.scene_spec import _items, plain


_SLOT = re.compile(r"\{(after\.)?([A-Za-z][A-Za-z0-9_]*)\}")


def slots(spec, signals):
    """返回校验函数，确认一句模板只引用本图真实存在的量。"""
    logic = spec["logic"]
    keys = set(signals) | {c["key"] for c in spec["controls"]} | {"series"}
    def template(text, limit):
        text = plain(text, limit)
        for later, key in _SLOT.findall(text):
            if key not in keys or later and key in logic["derive"]:
                raise ValueError("讲解引用了未知状态或不适用的更新值")
        if set(_SLOT.sub("", text)) & {"{", "}"}:
            raise ValueError("讲解占位符无效")
        return text
    return template


def parse_narration(spec, raw, signals):
    logic = spec["logic"]
    template = slots(spec, signals)
    # 精简讲解中没写好的句子留空，由界面略过，不拿别处的文字顶替。
    brief = raw.get("brief") is True

    from domain.probes import questions
    if any(k in raw for k in ("answer", "correct", "solution")):
        raise ValueError("讲解不能指定标准答案")
    predictions = questions(logic, raw.get("predictions", {}))
    source = raw.get("rules")
    if not isinstance(source, dict) or set(source) != {r["id"] for r in logic["rules"]}:
        raise ValueError("讲解没有覆盖每条规则")
    objects = {obj["id"] for obj in spec.get("objects", [])}
    templates = {}
    for name, item in source.items():
        if not isinstance(item, dict):
            raise ValueError("讲解规则格式错误")
        if any(k in item for k in ("answer", "correct", "solution")):
            raise ValueError("讲解不能指定标准答案")
        row = {key: "" if brief and key != "title" and not item.get(key) else template(item.get(key), cap) for key, cap in
               (("title", 48), ("clue", 100), ("why", 200), ("result", 140), ("otherwise", 160))}
        if not brief and not any(_SLOT.search(text) for text in row.values()):
            raise ValueError("讲解必须引用运行状态")
        if objects:
            focus = _items(item.get("focus", []), 5, 0 if brief else 1)
            if not set(focus) <= objects:
                raise ValueError("讲解焦点没有对应部件")
            row["focus"] = list(dict.fromkeys(focus))
        templates[name] = row
    extra = {"predictions": predictions} if predictions else {}
    if brief:
        extra.update(brief=True, skipped=int(number(raw.get("skipped", 0), 0, 96, integer=True)))
    return dict(given=template(raw.get("given"), 160), aim=template(raw.get("aim"), 110), rules=templates, **extra)


def render_walk(spec, story, review, params, events):
    logic = spec["logic"]
    choices = {c["key"]:c["options"] for c in spec["controls"] if c.get("options")}
    def expand(text):
        def value(match):
            source = after if match[1] else before
            if match[2] == "series":
                return "[" + ", ".join(format(v, ".7g") for v in source["@"]) + "]"
            if match[2] in choices:
                return choices[match[2]][int(source[match[2]])]
            return format(source[match[2]], ".7g")
        return _SLOT.sub(value, text)[:720]

    _, before, after = events[0]
    given = story["given"]
    if before["@"] and before["@"] != logic.get("series") and "{series}" not in given:
        given = "输入数列 {series}。" + given
    walk = dict(given=expand(given), aim=expand(story["aim"]), review=plain(review, 240),
                changes=[], baseline=params, steps=[], **{k: story[k] for k in ("brief", "skipped") if k in story})
    for i, (name, before, after) in enumerate(events):
        row = story["rules"][name]
        step = {k: expand(row[k]) for k in ("title", "clue", "why", "result")}
        step["ruleId"] = name
        step["reject"] = [{"label":"其他路径", "reason":expand(row["otherwise"])}] if row["otherwise"] else []
        if spec["kind"] == "scene":
            step.update(focus=row["focus"], at=spec["duration"] * i / len(events))
        elif spec["kind"] == "flow":
            node = next(r["node"] for r in logic["rules"] if r["id"] == name)
            if walk["steps"]:
                source = walk["steps"][-1]["focus"][0]
                if source != node and [source, node] not in spec["edges"]:
                    raise ValueError("运行路径没有对应的连线")
            step["focus"] = [node]
        elif "trace" in logic:
            step["focus"] = [i, i+1] if i+1 < len(events) else [i]
        else:
            step["focus"] = [min(len(before["@"])-1, max(0, int(before[k]))) for k in logic["markers"]] or [0]
        walk["steps"].append(step)
    return walk
