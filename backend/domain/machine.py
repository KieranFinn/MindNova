"""MGL 2.0 的有界状态转移。模型只声明数据，服务端复算，播放器执行同一份栈指令。"""
from domain.machine_walk import parse_narration, render_walk
from domain.scene_math import Compiler, number, symbol
from domain.scene_spec import _fields, _items, _order, plain

MAX_EVENTS = 96
BUDGET = 120000


class MachineBlocked(ValueError):
    """仅包含可复现的执行数据，不带问答、讲解或模型配置。"""
    def __init__(self, kind, reason, logic, params, events, env, *, stage="execute"):
        super().__init__(reason)
        self.kind = kind
        self.details = dict(kind=kind, stage=stage, reason=reason, params=params,
                            logic={k: v for k, v in logic.items() if k not in ("code", "markers", "probes")},
                            steps=[dict(rule=name, before=before) for name, before, _ in events],
                            current=env.copy())


def series_for(logic, values=None):
    if "series" not in logic:
        if values is not None:
            raise ValueError("图中没有可修改的数列")
        return []
    data = [number(v, -1e6, 1e6) for v in _items(logic["series"] if values is None else values, 32, 1)]
    if logic.get("ordered") and any(a > b for a, b in zip(data, data[1:])):
        raise ValueError("本例需要按升序排列的数列")
    return data


def normalize_logic(raw, controls, *, stored=False):
    try:
        return _compile_logic(raw, controls, stored)
    except MachineBlocked:
        raise
    except (ValueError, TypeError, ArithmeticError, KeyError, IndexError) as error:
        # 未通过结构与表达式校验的原文不进入诊断文件。
        reason = str(error) if type(error) is ValueError else "逻辑字段或公式无效"
        raise MachineBlocked("compile", reason, {}, {}, [], {}, stage="compile") from error


def _implicit_stop(logic, compiler):
    """仅补全唯一的、可证明再次执行仍会停在同一状态的条件分支。"""
    if any("$tick" in code for code in compiler.programs.values()):
        return None
    # 展开派生量，防止把通过间接引用改变分支的普通更新当成终止。
    deps = {key: {key} for key in logic["state"]}

    def reads(expr):
        result = {"@"} if "at" in compiler.programs.get(expr, ()) else set()
        for key in compiler.references([expr]):
            result.update(deps.get(key, ()))
        return result

    for key, expr in logic["derive"].items():
        deps[key] = reads(expr)
    rules = logic["rules"]
    guards = set().union(*(reads(r["when"]) for r in rules))
    writes = set()
    for rule in rules:
        writes.update(k for k, v in rule["set"].items() if k != v)
        if "swap" in rule or "write" in rule:
            writes.add("@")
    candidates = []
    for rule in rules:
        if rule["repeat"] != 1 or {"swap", "write"} & rule.keys() or not reads(rule["when"]) & writes:
            continue
        changed = {k for k, v in rule["set"].items() if k != v}
        # 写入后不能改变任何规则选择，再次写入也必须得到相同结果。
        if not changed & guards and not any(reads(rule["set"][k]) & changed for k in changed):
            candidates.append(rule)
    return candidates[0] if len(candidates) == 1 else None


def _compile_logic(raw, controls, stored):
    if stored and isinstance(raw, dict):
        raw = {k: v for k, v in raw.items() if k != "code"}
    _fields(raw, {"state", "derive", "rules", "series", "ordered", "markers", "limit", "probes"})
    c = Compiler(series="series" in raw)
    keys = {v["key"] for v in controls}
    reserved = {"length", "tick", "series", "after", "at"}
    if len(keys) != len(controls) or keys & reserved:
        raise ValueError("输入变量重复")
    known = keys | {"length", "tick"}
    def expression(value):
        if type(value) is bool:
            value = int(value)
        return c.scalar(value)

    def bindings(data):
        if not isinstance(data, dict) or len(data) > 20:
            raise ValueError("逻辑变量表无效")
        values = {symbol(k): expression(v) for k, v in data.items()}
        if values.keys() & (reserved | known):
            raise ValueError("逻辑变量重名")
        order = _order(values, {k: c.references([v]) for k, v in values.items()}, known)
        return {k: values[k] for k in order}

    state = bindings(raw.get("state", {}))
    derive = bindings(raw.get("derive", {}))
    def checked(value):
        value = expression(value)
        if not c.references([value]) <= known:
            raise ValueError("规则引用了不存在的变量")
        return value

    rules = []
    ids = set()
    for item in _items(raw.get("rules"), 20, 1):
        _fields(item, {"id", "when", "set", "stop", "swap", "write", "repeat", "node", "presentation"})
        name = symbol(item.get("id"), variable=False)
        updates = item.get("set", {})
        stop = item.get("stop", False)
        if name in ids or type(stop) is not bool or not isinstance(updates, dict) or not updates.keys() <= state.keys():
            raise ValueError("规则编号、更新或终止标记无效")
        ids.add(name)
        rule = dict(id=name, when=checked(item.get("when", 1)), stop=stop,
                    set={k: checked(v) for k, v in updates.items()},
                    repeat=int(number(item.get("repeat", 1), 1, 64, integer=True)))
        if "presentation" in item:
            if item["presentation"] not in ("motion", "step"):
                raise ValueError("规则展示方式无效")
            rule["presentation"] = item["presentation"]
        if "node" in item:
            rule["node"] = int(number(item["node"], 0, 31, integer=True))
        for op in ("write", "swap"):
            if op in item:
                if not c.series or {"write", "swap"} <= item.keys():
                    raise ValueError("数列操作不适用")
                rule[op] = [checked(v) for v in _items(item[op], 2, 2)]
        rules.append(rule)
    logic = dict(state=state, derive=derive, rules=rules, code=c.programs,
                 limit=int(number(raw.get("limit", MAX_EVENTS), 1, MAX_EVENTS, integer=True)))
    if "probes" in raw:
        from domain.probes import probes
        logic["probes"] = probes(raw["probes"], logic, controls)
    if c.series:
        if type(raw.get("ordered", False)) is not bool:
            raise ValueError("数列约束无效")
        logic.update(series=series_for(raw), ordered=raw.get("ordered", False))
    markers = raw.get("markers", {})
    if not isinstance(markers, dict) or len(markers) > 5 or not markers.keys() <= known:
        raise ValueError("标记需要绑定已有变量")
    logic["markers"] = {k: plain(v, 16) for k, v in markers.items()}
    if not keys <= (set().union(*c.dependencies.values()) | markers.keys()):
        raise ValueError("调节器没有用于计算条件或状态")
    def blocked(kind, reason):
        defaults = {v["key"]: v["initial"] for v in controls}
        return MachineBlocked(kind, reason, logic, defaults, [], {}, stage="compile")

    if not any(rule["stop"] for rule in rules):
        end = None if stored else _implicit_stop(logic, c)
        if end is None:
            raise blocked("missing_stop", "缺少停止条件，无法唯一确定哪条规则应当结束")
        end["stop"] = True
    for rule in rules:
        if (not rule["stop"] and not rule["set"] and not {"write", "swap"} & rule.keys()
                and "tick" not in c.references([rule["when"]])):
            raise blocked("idle", "当前状态存在既不推进也不停止的规则 " + rule["id"])
    if not stored and logic["limit"] < MAX_EVENTS:
        _check_limit(logic, controls)
    return logic


def _check_limit(logic, controls):
    """初次编译时识别把推进次数当作总事件数的短预算。已保存的程序不改写。"""
    defaults = {c["key"]: c["initial"] for c in controls}
    probes = [defaults] + [{**defaults, c["key"]: c[k]} for c in controls
                           for k in ("min", "max") if c[k] != c["initial"]]
    for params in probes:
        try:
            execute(logic, params)
        except MachineBlocked as error:
            if error.kind == "limit":
                # 后续审图、讲解及各边界仍须按同一硬上限走完，不能把截断当成成功。
                logic["limit"] = MAX_EVENTS
                return
        except ValueError:
            # 由原有校验路径报告越界等具体错误。
            continue


def bind_ranges(logic, controls):
    """只推断直接比较数列元素的控件，不推断间接运算、分类值或索引。"""
    if "series" not in logic:
        if any("range" in c for c in controls):
            raise ValueError("动态范围需要可编辑数列")
        return
    code = logic["code"]
    values = {"$"+k for k, expr in logic["derive"].items() if code.get(expr, [None])[-1] == "at"}
    compared = set()
    for tokens in code.values():
        if tokens[-1] not in ("eq", "ne", "lt", "gt", "le", "ge"):
            continue
        if len(tokens) == 4 and tokens[-2] == "at":
            compared.add(tokens[0])
        elif len(tokens) == 4 and tokens[-3] == "at":
            compared.add(tokens[-2])
        elif len(tokens) == 3:
            if tokens[0] in values:
                compared.add(tokens[1])
            if tokens[1] in values:
                compared.add(tokens[0])
    for c in controls:
        if "$"+c["key"] in compared and "options" not in c:
            c["range"] = "series"


def signals(logic):
    return [*logic["state"], *logic["derive"], "length", "tick"]


def execute(logic, params, series=None):
    try:
        return _execute(logic, params, series)
    except (ArithmeticError, KeyError, IndexError, TypeError) as error:
        raise ValueError("当前输入无法完成运算") from error


def _execute(logic, params, series):
    data = series_for(logic, series)
    c = Compiler(programs=logic["code"], series=bool(data))
    env = {**params, "length": len(data), "tick": 0, "@": data}
    budget = BUDGET
    def calc(expr):
        nonlocal budget
        budget -= len(c.programs[expr]) if isinstance(expr, str) else 1
        if budget < 0:
            raise ValueError("超过图解运算预算")
        return c.calculate(expr, env)

    def update(rows):
        for key, expr in rows.items():
            env[key] = calc(expr)

    def index(expr):
        v = calc(expr)
        if v != int(v) or not 0 <= v < len(data):
            raise ValueError("数列修改位置越界")
        return int(v)

    update(logic["state"])
    events = []
    timed = any("$tick" in code for code in c.programs.values())
    seen = {}

    def blocked(kind, reason):
        return MachineBlocked(kind, reason, logic, params, events, env)

    def resolve_stall(stuck):
        # 只在已证明会永久重复时检查后续分支。无条件兜底不能代替真实停止条件。
        rest = logic["rules"][logic["rules"].index(stuck)+1:]
        matches = [r for r in rest if calc(r["when"])]
        if len(matches) == 1 and matches[0]["stop"]:
            dynamic = {"$"+k for k in logic["state"]} | {"at"}
            for key, expr in logic["derive"].items():
                if not dynamic.isdisjoint(c.programs.get(expr, ())):
                    dynamic.add("$"+key)
            if not dynamic.isdisjoint(c.programs.get(matches[0]["when"], ())):
                return matches[0]
        cause = "多条后续规则同时成立" if len(matches) > 1 else "没有唯一明确的停止条件"
        raise blocked("stall", f"当前状态在第 {len(events)+1} 步由规则 {stuck['id']} 重复，{cause}，增加步数也无法结束")

    for _ in range(logic["limit"]):
        update(logic["derive"])
        before = env.copy()
        if not timed:
            signature = (tuple(env[k] for k in logic["state"]), tuple(data))
            if signature in seen:
                raise blocked("cycle", f"当前状态在第 {len(events)+1} 步回到第 {seen[signature]} 步，增加步数也无法结束")
            seen[signature] = len(events)+1
        rule = next((r for r in logic["rules"] if calc(r["when"])), None)
        if not rule:
            raise blocked("gap", f"当前状态在第 {len(events)+1} 步找不到可执行的规则")
        j = 0
        while j < rule["repeat"]:
            if j:
                update(logic["derive"])
                if next((r for r in logic["rules"] if calc(r["when"])), None) is not rule:
                    break
            changes = {key: calc(val) for key, val in rule["set"].items()}
            output = data
            if "swap" in rule:
                left, right = map(index, rule["swap"])
                output = data.copy()
                output[left], output[right] = data[right], data[left]
            if "write" in rule:
                key, expr = rule["write"]
                output = data.copy()
                output[index(key)] = number(calc(expr), -1e6, 1e6)
            if not timed and not rule["stop"] and output == data and all(env[k] == v for k, v in changes.items()):
                if j:
                    break  # 结束已推进的连续微步，下一事件单独展示终止原因。
                rule = resolve_stall(rule)
                continue
            data = output
            env.update(changes)
            env["@"] = data
            env["tick"] += 1
            j += 1
        if rule["stop"]:
            update(logic["derive"])
        events.append((rule["id"], before, env.copy()))
        if rule["stop"]:
            return events
    raise blocked("limit", f"在步数限制内未结束，已执行 {len(events)} 步，最后一条规则为 {rule['id']}")


def continuous(logic, events, index):
    """与播放器一致，识别显式连续运动及旧版的完整归一化插值。"""
    name = events[index][0]
    rule = next(r for r in logic["rules"] if r["id"] == name)
    if rule["stop"] or "write" in rule or "swap" in rule or rule.get("presentation") == "step":
        return False
    first = end = index
    while first and events[first-1][0] == name:
        first -= 1
    while end+1 < len(events) and events[end+1][0] == name:
        end += 1
    if rule.get("presentation") == "motion":
        return end > first
    keys = [k for k in logic["state"] if events[first][1][k] != events[end][2][k]]
    if len(keys) != 1 or end-first < 2:
        return False
    phase = keys[0]
    return (events[first][1][phase] == 0 and abs(events[end][2][phase]-1) < 1e-8
            and all(a[phase] <= b[phase] and all(a[k]==b[k] for k in logic["state"] if k!=phase)
                    for _,a,b in events[first:end+1]))


def sample(logic, params, series, progress):
    events = execute(logic, params, series)
    position = min(1, max(0, progress)) * len(events)
    index = min(len(events)-1, int(position))
    _, before, after = events[index]
    end = events[index+1][1] if index + 1 < len(events) else after
    u = min(1, max(0, (position-index-.18)/.64))
    fraction = position-index if continuous(logic, events, index) else u*u*(3-2*u)
    env = {k: before[k]+(end[k]-before[k])*fraction for k in signals(logic)}
    env["@"] = before["@"] if fraction < .5 else after["@"]
    return env


def narration(spec, raw):
    return parse_narration(spec, raw, signals(spec["logic"]))


def make_walk(spec, story, review, params, series=None, *, stored=False):
    logic = spec["logic"]
    events = execute(logic, params, series)
    from domain.probes import check_claims
    if not stored:
        check_claims(story, events)
    return render_walk(spec, story, review, params, events)
