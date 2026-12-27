"""从首个偏差开始缩减。每次候选都交给新的离线实例，只有相同错误才算复现。"""

import copy
import math
import re
import time
from typing import Any, Callable

from testing.runner.bindings import refs

Steps = list[dict[str, Any]]
Failure = dict[str, Any]


class Exhausted(Exception):
    """共享动作、调用或时间配额不足以做下一次完整尝试。"""


def _shape(value: str) -> str:
    if value in ("None", "null"):
        return "missing"
    if value in ("True", "False"):
        return "boolean"
    if value.startswith(("[", "{", "(")):
        return "object"
    return "number" if re.fullmatch(r"-?[0-9]+(?:\.[0-9]+)?", value) else "text"


def signature(failure: Failure | None) -> tuple[str, ...] | None:
    if not failure:
        return None
    path = re.sub(r"\[\d+\]", "[]", failure.get("path", ""))
    path = re.sub(r"\b[\da-f]{8}-[\da-f-]{27,}\b", "<id>", path)
    logical = failure.get("logicalObject") or path
    actual, expected = str(failure.get("actual")), str(failure.get("expected"))
    detail = re.search(r"['\"]code['\"]:\s*['\"]([a-z_]+)", actual)
    status = re.search(r"\b([45]\d\d)\b", actual) if failure.get("checkId") == "action.Refused" else None
    matched = detail or status
    code = failure.get("errorCode") or (matched.group(1) if matched else failure["type"])
    kind = failure.get("mismatchKind") or f"{path}:{_shape(expected)}→{_shape(actual)}"
    return failure["checkId"], code or failure["type"], logical, kind, failure["layer"]


def dependencies(steps: Steps) -> dict[str, set[str]]:
    """显式编号、隐式预览、恢复快照及并发屏障都可能是前置条件。"""
    created: dict[str, str] = {}
    needed: dict[str, set[str]] = {}
    snapshots: dict[str, str] = {}
    adopted: dict[str, str] = {}
    answers: dict[str, str] = {}
    bundles: list[list[str]] = []
    group: list[str] = []
    close = ""
    for step in steps:
        key, kind = step["id"], step["type"]
        data = step.get("input", {})
        node = step.get("target", {}).get("$ref")
        needed[key] = {created[name] for name in refs(step) if name in created}
        for name in step.get("bind", {}):
            created[name] = key
        if kind == "capsule.adopt":
            adopted[node] = key
        if kind == "capsule.return" and node in adopted:
            needed[key].add(adopted[node])
        if kind == "chat.send":
            answers[node] = key
        if kind == "storage.upgradeTwice" and node in answers:
            needed[key].add(answers[node])
        if kind == "storage.backup":
            snapshots[data["name"]] = key
        if kind in ("storage.restore", "storage.verifySnapshot") and data["name"] in snapshots:
            needed[key].add(snapshots[data["name"]])
            snapshots[data["name"]] = key
        if kind in ("test.fault", "abstract.preview", "replay.open"):
            close = {"test.fault": "chat.retry", "abstract.preview": "abstract.apply", "replay.open": "replay.close"}[kind]
            group = []
            bundles.append(group)
        if close:
            group.append(key)
            if kind == close:
                close = ""
    for members in bundles:
        for key in members:
            needed[key].update(set(members) - {key})
    return needed


def _closure(deps: dict[str, set[str]], keep: set[str]) -> set[str]:
    found = set(keep)
    while more := {item for key in found for item in deps[key]} - found:
        found |= more
    return found


def _without(steps: Steps, deps: dict[str, set[str]], gone: set[str]) -> Steps:
    while more := {step["id"] for step in steps if deps[step["id"]] & gone} - gone:
        gone |= more
    return [step for step in steps if step["id"] not in gone]


def _simpler(step: dict[str, Any]):
    for name, old in step.get("input", {}).items():
        if name in ("text", "title", "name") and isinstance(old, str) and len(old) > 1:
            if name == "name" and step["type"] not in ("region.create", "region.rename"):
                continue
            yield name, old[:1]
            if len(old) > 3:
                yield name, old[:len(old) // 2]
        elif name in ("dx", "dy") and old:
            yield name, 0
        elif name == "after" and old > 1:
            yield name, 1
        elif name == "place" and old != [0, 0]:
            yield name, [0, 0]


def minimize(
    steps: Steps, first: Failure, replay: Callable[[Steps], Failure | None], *,
    max_tries: int = 20, max_seconds: float = 600, repeats: int = 3,
) -> dict[str, Any]:
    failed = first["actionId"]
    end = next(index + 1 for index, step in enumerate(steps) if step["id"] == failed)
    prefix = copy.deepcopy(steps[:end])
    needed = dependencies(prefix)
    fixed = _closure(needed, {failed})
    wanted = signature(first)
    deadline = time.monotonic() + min(600, max_seconds)
    log: list[dict[str, Any]] = []
    best, matches, completed = prefix, 0, 0

    def try_it(candidate: Steps, stage: str) -> bool:
        if time.monotonic() >= deadline or len(log) >= min(20, max_tries):
            raise Exhausted
        got = signature(replay(candidate))
        log.append({"stage": stage, "actions": len(candidate), "matches": got == wanted, "signature": got})
        return got == wanted

    def result(status: str) -> dict[str, Any]:
        return {"steps": best, "status": status, "matches": matches, "repeats": completed, "attempts": log,
                "depends": {key: sorted(value) for key, value in dependencies(best).items() if value},
                "failureIndex": end, "signature": wanted}

    try:
        for _ in range(repeats):
            matches += int(try_it(prefix, "confirm"))
            completed += 1
        if matches < repeats:
            return result("flaky" if matches else "not_reproduced")

        # 先裁到静态依赖闭包。仍依赖隐式前置状态时，再逐级缩小删除块。
        essential = [step for step in best if step["id"] in fixed]
        if len(essential) < len(best) and try_it(essential, "dependencies"):
            best = essential
        granularity = 2
        while optional := [step["id"] for step in best if step["id"] not in fixed]:
            chunk = math.ceil(len(optional) / granularity)
            for at in range(0, len(optional), chunk):
                candidate = _without(best, needed, set(optional[at:at + chunk]))
                if try_it(candidate, "ddmin"):
                    best = candidate
                    granularity = max(2, granularity - 1)
                    break
            else:
                if granularity >= len(optional):
                    break
                granularity = min(len(optional), granularity * 2)
        for index in range(len(best)):
            for key, value in _simpler(best[index]):
                current = best[index]["input"][key]
                if isinstance(current, str) and len(value) >= len(current):
                    continue
                candidate = copy.deepcopy(best)
                candidate[index]["input"][key] = value
                if key == "text" and candidate[index]["type"] in ("chat.send", "chat.start"):
                    request = set(candidate[index].get("bind", {}))
                    for other in candidate[index + 1:]:
                        if other["type"] == "chat.retry" and refs(other) & request:
                            other["input"]["text"] = value
                if try_it(candidate, "simplify"):
                    best = candidate
        return result("reduced" if best != steps else "unchanged")
    except Exhausted:
        return result("budget")
