"""同一框架下的规则、预测和个人证据。MEL 不参与比较或判分。"""
import math
import re
from datetime import timedelta
from uuid import NAMESPACE_URL, uuid5

from domain.scene_math import number, symbol
from domain.scene_spec import _fields, _items, plain


def probes(raw, logic, controls):
    fields = {c["key"]: c for c in controls}
    rules = {r["id"] for r in logic["rules"]}
    names = fields.keys() | logic["state"].keys() | logic["derive"].keys()
    ids, result = set(), []
    for p in _items(raw, 4, 1):
        _fields(p, {"id", "rule", "left", "right", "unit", "drag", "inputs", "timed"})
        key = symbol(p.get("id"), variable=False)
        if key in ids or p.get("rule") not in rules:
            raise ValueError("预测编号重复或未绑定运行规则")
        ids.add(key)
        left, right = p.get("left"), p.get("right")
        if left == right or left not in names or right not in names:
            raise ValueError("预测须比较两个不同的真实运行量")
        inputs = _fields(p.get("inputs", {}), set(fields))
        for name, v in inputs.items():
            c = fields[name]
            number(v, c["min"], c["max"])
            steps = (v - c["min"]) / c["step"]
            if v != c["max"] and abs(steps-round(steps)) > 1e-7:
                raise ValueError("预测参数没有对齐控件步长")
        row = dict(id=key, rule=p["rule"], left=left, right=right, inputs=inputs)
        if "timed" in p:
            if type(p["timed"]) is not bool:
                raise ValueError("预测计时标记无效")
            row["timed"] = p["timed"]
        if "unit" in p:
            row["unit"] = plain(p["unit"], 12)
        if "drag" in p:
            field = fields.get(p["drag"])
            if not field or field.get("options") or field["key"] in inputs:
                raise ValueError("预测拖动量须绑定可自由调节的数值控件")
            row["drag"] = p["drag"]
        result.append(row)
    return result


def questions(logic, source):
    ids = {p["id"] for p in logic.get("probes", [])}
    if not isinstance(source, dict) or set(source) != ids:
        raise ValueError("讲解预测题与运行实验编号不一致")
    out = {}
    for key, item in source.items():
        _fields(item, {"prompt", "labels", "reasons", "reflect"})
        reasons = _fields(item.get("reasons"), {"lt", "gt", "eq"})
        labels = [plain(s, 24) for s in _items(item.get("labels"), 2, 2)]
        if labels[0] == labels[1]:
            raise ValueError("讲解预测的两个观测量需要不同的名称")
        out[key] = dict(prompt=plain(item.get("prompt"), 110), labels=labels,
                        reasons={k: plain(reasons.get(k), 76) for k in ("lt", "eq", "gt")})
        if "reflect" in item:
            tips = _fields(item["reflect"], {"lt", "eq", "gt"})
            out[key]["reflect"] = {k: plain(v, 90) for k,v in tips.items()}
            if any(not v.endswith(("？","?")) for v in out[key]["reflect"].values()):
                raise ValueError("讲解中的反思提示只允许提问")
    return out


def compare(a, b):
    return "eq" if math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12) else "lt" if a < b else "gt"


def measure(logic, p, params, series=None, story=None):
    from domain.machine import execute
    events = execute(logic, params, series)
    if story:
        check_claims(story, events)
    if not any(name == p["rule"] for name, _, _ in events):
        raise ValueError("预测绑定的规则在当前输入下没有执行")
    end = events[-1][2]
    a, b = end[p["left"]], end[p["right"]]
    return dict(left=a, right=b, relation=compare(a, b))


def check_geometry(logic, connected):
    for p in logic["probes"]:
        if not {p["left"], p["right"]} <= connected:
            raise ValueError("预测的两项读数必须同时驱动画面")


def validate_run(spec, p, params, series=None, story=None):
    m = spec["logic"]
    result = measure(m, p, params, series, story or spec.get("narration"))
    if p.get("timed") and (spec["kind"] != "scene" or min(result["left"], result["right"]) < 0
                            or max(result["left"], result["right"]) > spec["duration"]):
        raise ValueError("预测计时点必须位于场景的播放范围内")
    # 直接用左右标签写出的断言也必须与本次终态相符。
    text = story or spec.get("narration", {})
    if text:
        labels = text["predictions"][p["id"]]["labels"]
        row = text["rules"][p["rule"]]
        for field in ("clue", "result", "why"):
            sentence = row[field].replace(labels[0], "{lhs}").replace(labels[1], "{rhs}")
            for a, op, b in _ASSERT.findall(sentence):
                if {a,b} == {"lhs", "rhs"}:
                    relation = result["relation"] if a == "lhs" else compare(result["right"], result["left"])
                    if op not in _ALLOWED[relation]:
                        raise ValueError("讲解 " + p["rule"] + "." + field + " 的比较与预测实测相反")
    return result


def verify_inputs(spec, story):
    m = spec["logic"]
    defaults = {c["key"]: c["initial"] for c in spec["controls"]}
    for p in m.get("probes", []):
        params = {**defaults, **p["inputs"]}
        validate_run(spec, p, params, story=story)
        if "drag" in p:
            field = next(c for c in spec["controls"] if c["key"] == p["drag"])
            for v in (field["min"], field["max"]):
                validate_run(spec, p, {**params, field["key"]: v}, story=story)


def observation(figure, probe_id, choice, params, series=None):
    from domain.figure_specs import params as validate
    spec = figure.spec
    p = next((p for p in spec.get("logic", {}).get("probes", []) if p["id"] == probe_id), None)
    if not p or choice not in ("lt", "eq", "gt") or set(params) != {c["key"] for c in spec["controls"]}:
        raise ValueError("预测编号、选择或输入不完整")
    validate(spec, params, series)
    if any(params[k] != v for k, v in p["inputs"].items()):
        raise ValueError("实验条件已改变，请重新预测")
    result = validate_run(spec, p, params, series)
    question = spec["narration"]["predictions"][probe_id]
    return dict(figureId=figure.id, figureVersion=figure.version, framework=figure.framework,
                ruleId=p["rule"], probeId=probe_id, title=spec["title"], prompt=question["prompt"],
                labels=question["labels"], unit=p.get("unit", ""), params=params, series=series,
                choice=choice, reason=question["reasons"][choice], observed=result,
                matched=choice == result["relation"])


def personal_units(facts, messages):
    """本节点同一来源的实验按框架与规则分组。"""
    from domain.evidence import content_revision
    groups = {}
    for fact in facts:
        if fact.kind != "figure.predicted" or fact.actor != "user" or fact.mode != "live":
            continue
        msg, e = messages.get(fact.message_id), fact.evidence
        if not msg or msg.node_id != fact.node_id or content_revision(msg.content) != fact.source_revision:
            continue
        try:
            key = str(uuid5(NAMESPACE_URL, f'mindnova/law/{fact.subject_id}/{e["framework"]}/{e["ruleId"]}'))
            result = e["observed"]
            if e["figureId"] != fact.subject_id or e["figureVersion"] != fact.version:
                continue
            title = e["title"] + " · " + e["ruleId"]
            relation = {"lt":" ＜ ", "eq":" ＝ ", "gt":" ＞ "}[e["choice"]].join(e["labels"])
            summary = e["prompt"] + "  " + ("猜对" if e["matched"] else "待复习") + " · " + relation + "，" + e["reason"]
            detail = "，".join(f'{label} {result[k]:.7g}{e["unit"]}' for label, k in zip(e["labels"], ("left","right")))
            unit = groups.setdefault(key, dict(id=key, version=1, nodeId=fact.node_id, kind="实验记录",
                law=dict(figureId=e["figureId"], framework=e["framework"], ruleId=e["ruleId"]),
                claim=title, examples=[], origin="个人预测",
                sources=[dict(nodeId=fact.node_id, messageId=fact.message_id, sourceRevision=fact.source_revision)],
                links=[], evidenceSeqs=[]))
            if len(unit["examples"]) < 4:
                unit["examples"].append(summary + "。实测 " + detail)
                unit["evidenceSeqs"].append(fact.seq)
        except (KeyError, TypeError, ValueError):
            continue
    return list(groups.values())


def progress(facts, framework, now):
    result = {}
    for fact in facts:
        e = fact.evidence
        if (fact.actor != "user" or fact.mode != "live" or e.get("framework") != framework
                or fact.kind != "figure.predicted" or not e.get("probeId")):
            continue
        result.setdefault(e["probeId"], dict(matched=e["matched"], choice=e["choice"],
            due=not e["matched"] and now >= fact.at + timedelta(days=3), params=e["params"]))
    return result


# 仅约束直接断言。反事实、自然语言假设与说明不能作为答案。
_ASSERT = re.compile(r"\{((?:after\.)?\w+)\}\s*(<=|>=|==|!=|≤|≥|不等于|大于|小于|等于|[<>=])\s*\{((?:after\.)?\w+)\}")
_ALLOWED = {"lt": {"<", "<=", "≤", "!=", "小于", "不等于"}, "eq": {"=", "==", "<=", ">=", "≤", "≥", "等于"},
            "gt": {">", ">=", "≥", "!=", "大于", "不等于"}}


def check_claims(story, events):
    for name, before, after in events:
        row = story["rules"][name]
        def value(key):
            return after[key[6:]] if key.startswith("after.") else before[key]
        for field in ("clue", "result", "why"):
            for a, op, b in _ASSERT.findall(row[field]):
                if "series" not in (a, b) and op not in _ALLOWED[compare(value(a), value(b))]:
                    raise ValueError("讲解 " + name + "." + field + " 的比较与运行结果相反")
