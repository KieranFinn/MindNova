"""将固定轮数的数值更新编译为通用 MGL 事件。轨迹只读，始终从运行结果重建。"""
from domain.machine import execute, normalize_logic
from domain.scene_math import number, symbol
from domain.scene_spec import _fields


def compile_trace(raw, controls, *, stored):
    key = symbol(raw["trace"])
    if stored:
        data = {k: v for k, v in raw.items() if k != "trace"}
        logic = normalize_logic(data, controls, stored=True)
        if "series" in logic or logic["markers"] or logic.get("probes") or len(logic["rules"]) != 2:
            raise ValueError("迭代轨迹的存档结构无效")
        end, advance = logic["rules"]
        count = logic["limit"] - 1
        if (end["id"] != "finish" or not end["stop"] or end["when"] != f"tick>={count}" or end["set"]
                or advance["id"] != "update" or advance["stop"] or advance["when"] != 1
                or any(r["repeat"] != 1 for r in logic["rules"])):
            raise ValueError("迭代轨迹的轮次规则无效")
    else:
        _fields(raw, {"trace", "state", "derive", "steps", "update"})
        count = int(number(raw.get("steps"), 1, 31, integer=True))
        data = dict(state=raw.get("state"), derive=raw.get("derive", {}), limit=count+1, rules=[
            dict(id="finish", when=f"tick>={count}", stop=True),
            dict(id="update", set=raw.get("update"), presentation="step"),
        ])
        logic = normalize_logic(data, controls)
    if not 1 <= count <= 31 or key not in logic["rules"][1]["set"]:
        raise ValueError("轨迹必须跟踪每轮更新的状态")
    defaults = {c["key"]: c["initial"] for c in controls}
    def values(params):
        return [event[1][key] for event in execute(logic, params)]
    base = values(defaults)
    for c in controls:
        if not any(values({**defaults, c["key"]: v}) != base for v in (c["min"], c["max"], (c["min"]+c["max"])/2)):
            raise ValueError("调节器没有改变迭代轨迹")
    return {**logic, "trace": key}, base
