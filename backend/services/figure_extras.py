"""用户点了才做的附加内容：先猜再验证的预测题，以及把已有练习对到图上。"""
from domain.casewalk import WalkError
from domain.figure_specs import Spec, normalize
from domain.probes import questions, verify_inputs
from services.figure_words import BAD, rows, words


def with_probes(spec: Spec, raw: Spec) -> Spec:
    """逐题核对，能实测出结果、又和画面有关的才留下。"""
    asked = raw.get("predictions") if isinstance(raw.get("predictions"), dict) else {}
    base = {k: v for k, v in spec.items() if k not in ("walk", "narration", "programs", "params")}
    rules = {k: v for k, v in spec["logic"].items() if k not in ("code", "probes")}
    kept, texts, result = [], {}, None
    # 计时方式用不上时，去掉计时再试一次。
    source = [p for p in rows(raw.get("probes"))[:4] if isinstance(p, dict)]
    for probe in [v for p in source for v in ([p, {**p, "timed": False}] if p.get("timed") is True else [p])]:
        if probe.get("id") in texts:
            continue
        try:
            key, item = probe["id"], asked[probe["id"]]
            reasons = {k: words(item["reasons"][k], 76) for k in ("lt", "eq", "gt")}
            text = dict(prompt=words(item["prompt"], 110), labels=[words(v, 24) for v in item["labels"]], reasons=reasons)
            tips = item.get("reflect") if isinstance(item.get("reflect"), dict) else {}
            if tips := {k: v for k in ("lt", "eq", "gt") if (v := words(tips.get(k), 90)).endswith(("？", "?"))}:
                text["reflect"] = tips
            probe = {k: v for k, v in probe.items() if k in ("id", "rule", "left", "right", "inputs", "drag", "timed")
                     and v not in (None, "", False)} | {"unit": words(probe.get("unit"), 12)}
            if not probe["unit"]:
                del probe["unit"]
            logic = {**rules, "probes": [*kept, probe]}
            checked = normalize({**base, "logic": logic})
            story = {**spec["narration"], "predictions": questions(checked["logic"], {**texts, key: text})}
            verify_inputs(checked, story)
        except BAD:
            continue
        kept.append(probe)
        texts[key] = text
        result = {**checked, "narration": story, "walk": spec["walk"]}
    if not result:
        raise WalkError("没有出成能验证的预测题")
    return result
