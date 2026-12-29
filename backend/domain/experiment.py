"""手动改变定量参数才算实验。排版、旋转、播放进度和模型补图不计为学习成果。"""
from domain.figure_specs import limits_for
from domain.figures import Figure
from domain.scene_math import Compiler


def parameters(spec: dict, state: dict) -> dict:
    values = {key: interval[2] for key, interval in limits_for(spec).items()}
    return {**values, **spec.get("params", {}), **state.get("params", {})}


def readings(spec: dict, state: dict, values: dict) -> list[dict]:
    if spec["kind"] != "scene" or not spec.get("readings"):
        return []
    # 使用校验过的有界指令，与播放器的 t 和 p 采用同一时间基准。
    calc = Compiler(programs=spec["programs"])
    t = state.get("time", 0)
    try:
        env = {**values, "t": t, "p": t/spec["duration"], "u": 0, "v": 0, "i": 0, "n": 0}
        if spec.get("logic"):
            from domain.machine import sample
            env.update(sample(spec["logic"], values, state.get("series"), env["p"]))
        for key, expr in spec["vars"].items():
            env[key] = calc.calculate(expr, env)
    except (KeyError, ValueError, ArithmeticError, TypeError):
        return []
    result = []
    for item in spec["readings"]:
        try:
            output = calc.calculate(item["value"], env)
            result.append({"label": item["label"], "value": output, "unit": item.get("unit", "")})
        except (KeyError, ValueError, ArithmeticError, TypeError):
            continue
    return result


def checkpoint(figure: Figure, previous: dict | None, source: str, case_id: str | None = None):
    spec, state = figure.spec, figure.state
    current = parameters(spec, state)
    initial = parameters(spec, previous or {})
    changed = [key for key, value in current.items() if value != initial.get(key)]
    kind, actor = "figure.revision", "model"
    if source == "draft":
        if not changed or spec["kind"] != "scene":
            return None
        kind, actor = "figure.experiment", "user"
    elif source == "initial":
        kind = "figure.created"
    data = {"figureId": figure.id, "figureVersion": figure.version, "framework": figure.framework,
            "engine": "mn-scene/2" if spec.get("logic") else "mn-scene/1", "title": spec.get("title", "图解"), "source": source,
            "state": state, "params": current, "outputs": readings(spec, state, current)}
    if spec.get("logic") and kind == "figure.experiment":
        from domain.machine import execute
        trace = execute(spec["logic"], current, state.get("series"))
        index = state.get("tour", {}).get("index", 0)
        if type(index) is int and 0 <= index < len(trace):
            data["ruleId"] = trace[index][0]
    if previous is not None:
        data.update(baseline=initial, changes=changed, baselineOutputs=readings(spec, state, initial))
    if case_id:
        data["caseId"] = case_id
    return kind, actor, data
