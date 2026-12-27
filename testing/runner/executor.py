"""照着案例一步步做，每步做完就核对，遇到第一处不对就停下来留证据，不接着往下做。"""

import json
import sqlite3
import time
from collections import Counter
from contextlib import closing
from pathlib import Path
from typing import Any

from testing.drivers.http_driver import Api, Refused
from testing.drivers.ui_rpc import Ui, UiError
from testing.oracles.compare import Mismatch
from testing.oracles.observe import Tables, project, read, steps_of
from testing.runner.bindings import BindingError
from testing.runner.case import driver_of, ordered
from testing.runner.checks import run_checks
from testing.runner.journal import Journal, now
from testing.runner.registry import KIND_OF, Step, find
from testing.runner.run import Run
from testing.runner.sandbox import Engine, Sandbox
from testing.runner.verify import after

# 出了这些，说明这一步没做成；别的异常是测试程序自己的毛病，不在这里接
FAILURES = (UiError, Refused, BindingError, TimeoutError, ValueError, KeyError)


def run_case(case: dict[str, Any], platform: str, root: Path, run_id: str, attempt: str, pages: Path | None = None, load: tuple[str, ...] = ()) -> dict[str, Any]:
    box = Sandbox.create(root, run_id, case["caseId"], f"{platform}-fake", attempt)
    journal = Journal(box.path("evidence"))
    engine = Engine(box, load, pages if platform == "browser" else None)
    page: Ui | None = None
    result: dict[str, Any] = {
        "caseId": case["caseId"], "title": case["title"], "platform": platform, "mode": "fake", "attempt": attempt, "digest": case["digest"],
        "startedAt": now(), "status": "passed", "actions": [], "failure": None, "evidence": str(box.path("evidence")),
        "model": {"logicalCalls": 0, "physicalCalls": 0, "externalCalls": 0},
    }
    started = time.monotonic()
    try:
        engine.start()
        api = Api(engine.base, journal)
        if platform == "browser":
            page = Ui(box)
            size = case.get("viewport", {})
            result["browser"] = page.send("open", url=engine.base, **size)["browser"]
        run = Run(box, engine, journal, api, page)
        _steps(case, platform, run, result, started)
        result["model"]["logicalCalls"] = sum(item.get("calls", 0) for item in result["actions"])
        result["final"] = {"state": project(read(box.database), run.b), "history": [{key: value for key, value in item.items() if key != "seq"} for item in steps_of(read(box.database), run.b)]}
        api.close()
    finally:
        if page:
            page.close()
        engine.stop()
        result["durationMs"] = round((time.monotonic() - started) * 1000)
        result["finishedAt"] = now()
        journal.keep("result.json", result)
    return result


def _steps(case: dict[str, Any], platform: str, run: Run, result: dict[str, Any], started: float) -> None:
    limits = case["limits"]
    calls = 0
    for index, raw in enumerate(ordered(case["steps"])):
        entry: dict[str, Any] = {"id": raw["id"], "type": raw["type"], "status": "skipped", "note": raw.get("note", "")}
        result["actions"].append(entry)
        if result["failure"]:
            entry["reason"] = f"{result['failure']['actionId']} 没有通过"
            continue
        action = find(raw["type"], raw.get("version", 1))
        driver = driver_of(raw, platform)
        if driver not in action.drivers:
            entry.update(status="not_applicable", reason=f"{platform} 上没有这个动作")
            continue
        over = "动作数" if index >= limits["maxActions"] else "时间" if (time.monotonic() - started) * 1000 > limits["wallMs"] else ""
        if over:
            _fail(run, result, entry, "budget", [Mismatch("budget", over, "在上限以内", "超了")])
            continue
        began = time.monotonic()
        run.journal.write("actions.jsonl", action=raw["id"], type=raw["type"], state="prepared", driver=driver)
        before = run.calls_total
        tables = run.tables
        layer, found = _one(run, raw, driver)
        entry.update(status="passed", driver=driver, ms=round((time.monotonic() - began) * 1000), calls=run.calls_total - before)
        calls += entry["calls"]
        if not found and calls > limits["maxLogicalCalls"]:
            layer, found = "budget", [Mismatch("budget", "模型调用数", limits["maxLogicalCalls"], calls)]
        if found:
            _fail(run, result, entry, layer, found, tables)
        run.journal.write("actions.jsonl", action=raw["id"], state=entry["status"], ms=entry["ms"])


def _one(run: Run, raw: dict[str, Any], driver: str) -> tuple[str, list[Mismatch]]:
    """一步：先看前提，做，登记编号，记小账本，核对。返回出错的层次和对不上的地方。"""
    action = find(raw["type"], raw.get("version", 1))
    layer = "driver"
    try:
        target = raw.get("target", {}).get("$ref")
        step = Step(
            raw["id"], raw["type"], driver, raw, target, run.b.of(target) if target else None, run.b.resolve(raw.get("input", {})),
            raw.get("timeoutMs", 90_000 if action.calls else 15_000) / 1000,
        )
        if found := run_checks(run, raw.get("preconditions", []), step):
            return "precondition", found
        try:
            outcome = action.run(run, step)
        except Refused as error:
            if raw.get("refused") != error.status:
                raise
            if expected := raw.get("refusedCode"):
                code = error.body.get("code") if isinstance(error.body, dict) else None
                if code != expected:
                    return "business", [Mismatch("api.refusedCode", raw["type"], expected, code)]
        else:
            if raw.get("refused"):
                return "business", [Mismatch("api.refused", raw["type"], f"被拒绝（{raw['refused']}）", "做成了")]
            layer = "oracle"
            _bind(run, raw, outcome)
            if action.settle:
                action.settle(run, step, outcome)
            run.marks[step.id] = {region: len(run.folded(region)) for region in run.world.regions}
        layer = "business"
        found = after(run, step, action)
        return "business", found or run_checks(run, raw.get("expect", []), step)
    except FAILURES as error:
        return layer, [Mismatch(f"action.{type(error).__name__}", raw["type"], "做成", str(error)[:600])]


def _bind(run: Run, raw: dict[str, Any], outcome: dict[str, Any]) -> None:
    """新编号起名。列表里的第几个，只在还没有名字的里面数。"""
    fresh = {
        field: [item for item in (value if isinstance(value, list) else [value]) if item and item not in run.b.names]
        for field, value in outcome.items() if field in KIND_OF
    }
    for name, source in raw.get("bind", {}).items():
        _, field, *index = source.split(".")
        found = fresh.get(field, []) if index else [outcome.get(field)]
        at = int(index[0]) if index else 0
        if at >= len(found) or not found[at]:
            raise BindingError(f"{name} 要绑定的 {source} 没有出现")
        run.b.bind(name, found[at])
    for field, items in fresh.items():
        for index, item in enumerate(items):
            if item not in run.b.names:
                run.b.bind(f"{KIND_OF[field]}.{raw['id']}.{field}{index or ''}", item)


def _raw_delta(before: Tables, after: Tables) -> dict:
    """按整行多重集合比较，保留重复项；不让数据库行顺序改变制造假差异。"""
    result = {}
    for table in sorted(before.keys() | after.keys()):
        left, right = (Counter(json.dumps(row, sort_keys=True, default=str) for row in state.get(table, []))
                       for state in (before, after))
        if left != right:
            result[table] = {"before": [json.loads(row) for row in (left - right).elements()],
                             "after": [json.loads(row) for row in (right - left).elements()]}
    return result


def _fail(
    run: Run, result: dict[str, Any], entry: dict[str, Any], layer: str, found: list[Mismatch], before: Tables | None = None,
) -> None:
    """留下首个偏差的现场：库的副本、界面截图、对不上的每一处。"""
    first = found[0]
    entry["status"] = "failed"
    kept = [run.journal.keep(f"failure/{entry['id']}.json", [item.__dict__ for item in found])]
    with closing(sqlite3.connect(f"{run.box.database.as_uri()}?mode=ro", uri=True)) as source, closing(sqlite3.connect(run.box.path("evidence", "failure", "main.db"))) as copy:
        source.backup(copy)
    if before is not None:
        saved = read(run.box.path("evidence", "failure", "main.db"))
        kept.append(run.journal.keep("failure/change.json", {
            "delta": _raw_delta(before, saved), "previousStepCount": len(before["region_steps"]),
            "currentStepCount": len(saved["region_steps"]),
        }))
    if run.page:
        try:
            run.page.send("shot", path=str(run.box.path("evidence", "failure", f"{entry['id']}.png")), seconds=20)
            kept.append(run.journal.keep(f"failure/{entry['id']}-page.json", run.page.look()))
        except UiError:
            pass
    result["status"] = "failed"
    result["failure"] = {
        "actionId": entry["id"], "type": entry["type"], "layer": layer, "checkId": first.check, "path": first.path,
        "expected": repr(first.expected)[:400], "actual": repr(first.actual)[:400], "all": [str(item)[:300] for item in found[:20]], "evidence": kept,
        "lastGoodAction": next((item["id"] for item in reversed(result["actions"]) if item["status"] == "passed"), None),
    }
