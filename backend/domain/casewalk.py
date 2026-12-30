"""案例讲解的统一契约。只保存一个起始案例，每步直接使用上一步的结果。"""
import math
import re
import unicodedata
from typing import Any

from domain.lesson import outgoing
from domain.scene_math import Compiler, number
from domain.scene_spec import plain

Spec = dict[str, Any]


class WalkError(ValueError):
    """供界面展示的固定校验信息，不包含模型返回的原文。"""


def _key(s: str) -> str:
    return "".join(unicodedata.normalize("NFKC", s).casefold().split())


def _explain(raw: object, field: str, minimum: int = 4, maximum: int = 180) -> str:
    if raw is None or isinstance(raw, str) and not raw.strip():
        raise WalkError(f"缺少{field}")
    if not isinstance(raw, str):
        raise WalkError(f"{field}必须是纯文本")
    if len(raw) > maximum:
        raise WalkError(f"{field}超过 {maximum} 字")
    try:
        text = plain(raw, maximum)
    except ValueError as error:
        raise WalkError(f"{field}含链接、标记或禁用字符") from error
    if len(re.sub(r"[\W_]+", "", text)) < minimum:
        raise WalkError(f"{field}不够具体")
    return text


def reason_text(raw: object, field: str, *, template: bool = False) -> str:
    text = _explain(raw, field, 1 if template else 4, 200 if template else 180)
    # 过滤没有判断依据的导航提示。只约束表达质量，不识别科目或题目。
    if re.fullmatch(r"(?:请|本例|此处|这里|因此|所以|因为|这一项|该项|该选项|此选项|这条路|它)*"
                    r"(?:(?:沿着?|根据|顺着|按照)(?:连线|流程|箭头|图示|图中连线|步骤)(?:进入|继续|走向?|前往|到达)?"
                    r"(?:下一个?节点|下一步|下一个?环节)?|(?:不|未)?(?:适用|正确|符合|满足)(?:要求|条件|情况|题意|本例)?"
                    r"|(?:进入|继续|进行|选择)(?:下一个?节点|下一步)|无其他(?:选项|分支))[。！.!]*", _key(text)):
        raise WalkError(f"{field}只有结论，没有具体依据")
    return text


def _id(raw: object, size: int) -> int:
    if type(raw) is not int or not 0 <= raw < size:
        raise WalkError("引用了图中不存在的项目")
    return raw


def _focus(spec: Spec, value: object, *, overview: bool) -> list:
    if not isinstance(value, list) or len(value) > 5 or not value and not overview:
        raise WalkError("讲解没有标明对应的观察对象")
    if "objects" in spec:
        names = {o["id"] for o in spec["objects"]}
        if not all(isinstance(v, str) and v in names for v in value):
            raise WalkError("讲解引用了不存在的三维部件")
    else:
        for v in value:
            _id(v, len(spec["values"]))
    if len(set(value)) != len(value):
        raise WalkError("观察对象重复")
    return value


def _route(spec: Spec, steps: list, brief: bool = False) -> list[int]:
    if "nodes" not in spec:
        return list(range(len(steps)))
    ids = [_id(row.get("node"), len(spec["nodes"])) for row in steps]
    if len(set(ids)) != len(ids):
        raise WalkError("本次案例的主线重复经过同一节点")
    if spec["kind"] != "network" and not brief:
        starts = set(range(len(spec["nodes"]))) - {b for _, b in spec["edges"]}
        if starts and ids[0] not in starts:
            raise WalkError("案例没有从流程入口开始")
        if outgoing(spec, ids[-1]) - set(ids):
            raise WalkError("案例在得出结论前中断")
    for i, (a, b) in enumerate(zip(ids, ids[1:]), 1):
        if b not in outgoing(spec, a):
            raise WalkError(f"第 {i} 步与下一步没有对应的连线")
    return ids


def decisions_for(spec: Spec, raw: object) -> list[Spec]:
    """三维过程和数据图没有节点出边。把图中明确存在的备选解释在审图阶段固定下来。"""
    if not isinstance(raw, list) or len(raw) > 32 or ("nodes" in spec and raw):
        raise WalkError("图解备选项格式不正确")
    result = []
    for group in raw:
        if not isinstance(group, dict) or group.keys() - {"title", "options", "at"}:
            raise WalkError("备选判断缺少具体的比较条件")
        values = group.get("options")
        if not isinstance(values, list) or not 2 <= len(values) <= 32:
            raise WalkError("备选判断需要至少两个选项")
        options = [plain(v, 72) for v in values]
        if len(set(map(_key, options))) != len(options):
            raise WalkError("备选判断中含有重复的选项")
        choice: Spec = {"title": plain(group.get("title"), 80), "options": options}
        if group.get("at") is not None:
            if "duration" not in spec:
                raise WalkError("备选判断的时刻不适用于该图解")
            choice["at"] = number(group["at"], 0, spec["duration"])
            if choice["at"] >= spec["duration"]:
                raise WalkError("判断时点超出模拟时长")
        result.append(choice)
    return result


def _bind_decisions(steps: list[Spec], decisions: list[Spec], spec: Spec) -> None:
    covered: set[int] = set()
    for i, step in enumerate(steps):
        if "decision" not in step and "choice" not in step:
            continue
        index = _id(step.get("decision"), len(decisions))
        if index in covered:
            raise WalkError(f"第 {i+1} 步重复了已经讲过的判断")
        covered.add(index)
        group = decisions[index]
        if "at" in group:
            end = steps[i+1]["at"] if i+1<len(steps) else spec["duration"]
            if not step["at"] <= group["at"] < end:
                raise WalkError(f"第 {i+1} 步的判断和模拟时刻不一致")
        labels = {_key(name):name for name in group["options"]}
        chosen = step.get("choice")
        if type(chosen) is int:
            chosen = group["options"][_id(chosen, len(labels))]
        if not isinstance(chosen,str) or _key(chosen) not in labels:
            raise WalkError(f"第 {i+1} 步没有选中实际存在的分支")
        step["choice"] = labels.pop(_key(chosen))
        for alt in step["reject"]:
            key = _key(alt["label"])
            if key not in labels:
                raise WalkError(f"第 {i+1} 步的排除依据与实际选项不对应")
            alt["label"] = labels.pop(key)
        if labels:
            raise WalkError(f"第 {i+1} 步缺少其他选项的排除依据")
    if len(covered) != len(decisions):
        raise WalkError("案例遗漏了图中需要解释的分支")


def _reject(spec: Spec, ids: list[int], i: int, row: Spec) -> list[Spec]:
    # 分叉必须穷举真实的未选出边。直线、结论、数据和物理过程则对照具体的另一种解释。
    needed = set()
    if "nodes" in spec:
        needed = outgoing(spec, ids[i]) - set(ids[i+1:i+2])
        if i and spec["kind"] == "network":
            needed.discard(ids[i-1])
    rows = row.get("reject")
    if not isinstance(rows, list) or not 1 <= len(rows) <= (32 if needed or "decision" in row else 6):
        raise WalkError("没有解释为什么不选其他路径或判断")
    result: list[Spec] = []
    targets: set[int] = set()
    reasons: set[str] = set()
    names: set[str] = set()
    for option in rows:
        if not isinstance(option, dict) or option.keys() - {"to", "label", "reason", "focus"}:
            raise WalkError("未选项的格式不正确")
        reason = reason_text(option.get("reason"), "排除理由")
        if _key(reason) in reasons or _key(reason) == _key(row["why"]):
            raise WalkError("选择与排除理由必须逐项区分")
        reasons.add(_key(reason))
        if needed:
            target = option.get("to")
            if target is None and option.get("label") in spec["nodes"]:
                target = spec["nodes"].index(option["label"])
            target = _id(target, len(spec["nodes"]))
            if target not in needed or target in targets:
                raise WalkError("排除理由与实际分叉不匹配")
            targets.add(target)
            result.append({"to": target, "reason": reason})
        else:
            if option.get("to") is not None:
                raise WalkError("对照判断不能伪造图中不存在的连线")
            label = _explain(option.get("label"), "对照判断", 1, 72)
            if _key(label) in names or _key(label) == _key(reason):
                raise WalkError("对照判断没有独立的理由")
            names.add(_key(label))
            alt = {"label": label, "reason": reason}
            if "nodes" not in spec and option.get("focus"):
                alt["focus"] = _focus(spec, option["focus"], overview=False)
            result.append(alt)
    if targets != needed:
        raise WalkError("没有逐条解释其余分支为何不适用")
    return result


def _step(spec: Spec, row: Spec, i: int, ids: list[int], given: str, before: str, brief: bool = False) -> Spec:
    # 讲解器只认一个不可变的案例和一份承接状态。额外声明也不得悄悄更换它们。
    for key, expected in (("given",given), ("before",before), ("input",before)):
        if key in row and (not isinstance(row[key], str) or _key(row[key]) != _key(expected)):
            raise WalkError("引入了与原例或前一步不一致的新输入")
    clue = _explain(row.get("clue"), "案例依据", 1, 160)
    if len(clue) > 2 and (clue[0],clue[-1]) in (("“","”"), ("「","」"), ('"','"'), ("‘","’")):
        clue = _explain(clue[1:-1], "案例依据", 1, 160)
    if not any(_key(clue) in _key(item) for item in (given, before)):
        raise WalkError("判断依据无法对应原案例或上一步结果")
    why = _explain(row.get("why"), "选择理由", 2) if brief else reason_text(row.get("why"), "选择理由")
    result = _explain(row.get("result"), "本步结果", 1, 160)
    if not brief and _key(why) in {_key(clue), _key(result)}:
        raise WalkError("没有解释从依据到结论的关系")
    step: Spec = {"clue": clue, "why": why, "result": result, "reject": [] if brief else _reject(spec, ids, i, row)}
    if "nodes" in spec:
        step["node"] = ids[i]
        if not brief and _key(why) == _key(spec["nodes"][ids[i]]):
            raise WalkError("只复述了节点名称")
    else:
        scene = "objects" in spec
        step["title"] = plain(row.get("title"), 56)
        if row.get("decision") is not None or row.get("choice") is not None:
            step["decision"] = row.get("decision")
            step["choice"] = row.get("choice")
        step["focus"] = _focus(spec, row.get("focus"), overview=scene)
        if scene:
            step["at"] = number(row.get("at"), 0, spec["duration"])
            if step["at"] >= spec["duration"] or (i == 0 and step["at"] != 0):
                raise WalkError("时间不在对应的模拟区间内")
            if row.get("camera") is not None:
                cam = row["camera"]
                if not isinstance(cam, list) or len(cam) != 2:
                    raise WalkError("镜头角度无效")
                step["camera"] = [number(cam[0], -360, 360), number(cam[1], -89, 89)]
            if row.get("zoom") is not None:
                step["zoom"] = number(row["zoom"], .65, 3.5)
    return step


def normalize_walk(spec: Spec, raw: object) -> Spec:
    """生成与重新读档使用同一套检查。brief 是只留下合格步骤的精简讲解，skipped 记着省略了几步。"""
    if not isinstance(raw, dict):
        raise WalkError("没有收到完整的案例")
    walk: Spec = {
        "given": _explain(raw.get("given"), "具体案例", 2, 160),
        "aim": _explain(raw.get("aim"), "案例目标", 2, 100),
        "review": _explain(raw.get("review"), "图解核对依据", 5, 240),
    }
    brief = raw.get("brief") is True
    if brief:
        walk.update(brief=True, skipped=int(number(raw.get("skipped", 0), 0, 96, integer=True)))
    changes = raw.get("changes", [])
    if not isinstance(changes, list) or len(changes) > 24:
        raise WalkError("修订说明无效")
    walk["changes"] = [plain(s, 100) for s in changes]
    if "objects" in spec:
        baseline = raw.get("baseline")
        controls = spec["controls"]
        if not isinstance(baseline, dict) or set(baseline) != {v["key"] for v in controls}:
            raise WalkError("缺少本案例的模拟初值")
        walk["baseline"] = {c["key"]: number(baseline[c["key"]], c["min"], c["max"]) for c in controls}
    rows = raw.get("steps")
    minimum = 1 if brief else 3 if "objects" in spec else 2
    if not isinstance(rows, list) or not minimum <= len(rows) <= 32 or not all(isinstance(v, dict) for v in rows):
        raise WalkError("案例缺少完整的起点、推进过程或结论")
    ids = _route(spec, rows, brief)
    before = walk["given"]
    steps: list[Spec] = []
    reasons = set()
    for i, row in enumerate(rows):
        try:
            step = _step(spec, row, i, ids, walk["given"], before, brief)
            if "at" in step and steps and step["at"] <= steps[-1]["at"]:
                raise WalkError("模拟时刻没有依次向前推进")
            if not brief and _key(step["why"]) in reasons:
                raise WalkError("多步重复了同一句选择理由")
        except WalkError as error:
            raise WalkError(f"第 {i+1} 步{error}") from error
        except (TypeError, ValueError, ArithmeticError) as error:
            raise WalkError(f"第 {i+1} 步的对象或数值不正确") from error
        steps.append(step)
        reasons.add(_key(step["why"]))
        before = step["result"]
    if not brief and "objects" in spec and not any(s["focus"] for s in steps):
        raise WalkError("场景讲解没有定位到具体部件")
    decisions = decisions_for(spec, raw.get("decisions", []))
    _bind_decisions(steps, decisions, spec)
    if decisions:
        walk["decisions"] = decisions
    walk["steps"] = steps
    return walk

def scene_presence(spec: Spec, baseline: Spec):
    """返回函数，查询某一时刻画面里看得见哪些部件。只求值已经由场景编译器接受的算式，绝不运行模型代码。"""
    compiler = Compiler(programs=spec["programs"])
    parents = {o["id"]: o.get("parent") for o in spec["objects"]}

    def visible(t: float) -> set[str]:
        env = {**baseline, "t": t, "p": t/spec["duration"]}
        for key, expr in spec["vars"].items():
            env[key] = compiler.calculate(expr, env)
        for reading in spec["readings"]:
            compiler.calculate(reading["value"], env)
        opacity = {}
        active: set[str] = set()
        budget = 720
        for obj in spec["objects"]:
            count = max(0, math.floor(compiler.calculate(obj["count"], env) + .5))
            budget -= count * (1 + obj.get("dots", 0))
            if count > 96 or budget < 0:
                raise WalkError("当前初值下实例数量超过上限")
            parent = obj.get("parent")
            alpha = opacity[parent] if parent else 1
            key = obj["id"]
            opacity[key] = 0
            for j in range(count):
                env.update(i=j, n=count)
                amount = max(0., min(1., compiler.calculate(obj["opacity"], env))) * alpha
                opacity[key] = max(amount, opacity[key])
                if amount <= .001 or obj["type"] == "group":
                    continue
                active.add(key)
                break
        for key in tuple(active):
            while (key := parents[key]) is not None:
                active.add(key)
        return active
    return visible


def check_scene_steps(spec: Spec, walk: Spec) -> None:
    """按案例参数在各时段采样，确认讲到的部件当时看得见。"""
    if spec["kind"] != "scene":
        return
    visible = scene_presence(spec, walk["baseline"])
    steps = walk["steps"]
    for i, step in enumerate(steps):
        start = step["at"]
        end = steps[i+1]["at"] if i+1 < len(steps) else spec["duration"]
        active: set[str] = set()
        for ratio in (0, .25, .5, .75, .999):
            active.update(visible(start + ratio * (end-start)))
        if not active or not set(step["focus"]) <= active:
            raise WalkError(f"第 {i+1} 步指向了该时段没有显示的部件")
        # 对照的文字仍然有效。仅可定位的部件才提供镜头按钮。
        for option in step["reject"]:
            if "focus" in option and not set(option["focus"]) <= active:
                option.pop("focus")
