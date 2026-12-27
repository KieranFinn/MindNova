"""读案例，先把能查的都查完：格式、动作、引用、先后。有一处不对就不开始。"""

import hashlib
import json
from pathlib import Path
from typing import Any

from testing.runner import actions, actions_more, actions_recovery, actions_tools  # noqa: F401  导入就登记了全部动作
from testing.runner import actions_knowledge, actions_views  # noqa: F401
from testing.runner.bindings import refs
from testing.runner.checks import CHECKS
from testing.runner.registry import ACTIONS, KIND_OF, find
from testing.runner.schema import load, problems

CASES = Path(__file__).resolve().parents[1] / "cases"


class BadCase(ValueError):
    pass


def read_case(path: Path) -> dict[str, Any]:
    case = json.loads(path.read_text(encoding="utf-8"))
    if found := [*problems(case, load("case.schema.json")), *_mistakes(case)]:
        raise BadCase(f"{path.name}：" + "；".join(found[:8]))
    case["digest"] = hashlib.sha256(path.read_bytes()).hexdigest()
    return case


def all_cases() -> dict[str, Path]:
    found: dict[str, Path] = {}
    for path in sorted(CASES.rglob("*.json")):
        name = json.loads(path.read_text(encoding="utf-8")).get("caseId", path.stem)
        if name in found:
            raise BadCase(f"{name} 有两份")
        found[name] = path
    return found


def driver_of(step: dict[str, Any], platform: str) -> str:
    """没写就用这个平台惯用的：浏览器里在界面上做，接口平台走接口；只有测试自己会做的归测试。"""
    drivers = find(step["type"], step.get("version", 1)).drivers
    if drivers == ("runner",):
        return "runner"
    wanted = step.get("driver", "ui" if platform == "browser" and "ui" in drivers else "api")
    return wanted


def ordered(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按 next 写明的先后排；没写就接着上一步。"""
    follow = {step["id"]: step.get("next", [steps[index + 1]["id"]] if index + 1 < len(steps) else []) for index, step in enumerate(steps)}
    before = {step["id"]: 0 for step in steps}
    for targets in follow.values():
        for target in targets:
            if target not in before:
                raise BadCase(f"next 指着没有的一步：{target}")
            before[target] += 1
    by_id = {step["id"]: step for step in steps}
    ready, result = [step["id"] for step in steps if not before[step["id"]]], []
    while ready:
        current = ready.pop(0)
        result.append(by_id[current])
        for target in follow[current]:
            before[target] -= 1
            if not before[target]:
                ready.append(target)
    if len(result) != len(steps):
        raise BadCase("步骤的先后绕成了圈")
    return result


def _mistakes(case: dict[str, Any]) -> list[str]:
    steps = case.get("steps", [])
    if not all(isinstance(step, dict) and "id" in step and "type" in step for step in steps):
        return []
    found: list[str] = []
    ids = [step["id"] for step in steps]
    if len(set(ids)) != len(ids):
        found.append("步骤编号重了")
        return found
    wanted = {name.split("@")[0]: int(name.split("@")[1]) for name in case.get("requires", []) if "@" in name}
    known: set[str] = set()
    try:
        steps = ordered(steps)
    except BadCase as error:
        return [str(error)]
    for step in steps:
        where = f"{step['id']} {step['type']}"
        if "refusedCode" in step and "refused" not in step:
            found.append(f"{where}：指定 refusedCode 时必须写出 refused 状态码")
        if step["type"] not in ACTIONS:
            found.append(f"{where}：没有登记过这个动作")
            continue
        if step["type"] not in wanted:
            found.append(f"{where}：没有写进 requires")
        elif wanted[step["type"]] != ACTIONS[step["type"]].version:
            found.append(f"{where}：版本不对")
        needed = refs({"target": step.get("target"), "input": step.get("input", {}), "checks": step.get("preconditions", [])})
        found += [f"{where}：{name} 还没有定义" for name in sorted(needed - known)]
        for name, source in step.get("bind", {}).items():
            field = source.split(".")[1]
            if name in known:
                found.append(f"{where}：{name} 重复绑定")
            if field not in KIND_OF:
                found.append(f"{where}：{field} 不是编号，不能绑定")
            known.add(name)
        found += [f"{where}：没有这个检查 {item['check']}" for item in [*step.get("preconditions", []), *step.get("expect", [])] if item.get("check") not in CHECKS]
    return found
