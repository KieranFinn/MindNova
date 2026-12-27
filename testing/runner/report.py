"""把结果合成一份报告。失败、没测、不适用分开数，缺了平台就不算通过。"""

import json
import platform
import re
import statistics
from pathlib import Path
from typing import Any

from testing.runner.journal import now
from testing.runner.schema import load, problems
from testing.runner.sandbox import inside


def _counts(statuses: list[str], extra: bool = False) -> dict[str, int]:
    counts = {name: statuses.count(name) for name in ("passed", "failed", "skipped", "unverified")}
    result = {"planned": sum(counts.values()), **counts}
    if extra:
        result["notApplicable"] = statuses.count("not_applicable")
    return result


def overall(plan: dict[str, Any], results: list[dict[str, Any]], tasks: list[dict[str, Any]], cleaned: bool, cancelled: bool = False) -> str:
    statuses = [item["status"] for item in [*results, *tasks]]
    if cancelled:
        return "cancelled"
    if "failed" in statuses or not cleaned:
        return "failed"
    if (any(status != "passed" for status in statuses) or plan["missingPlatforms"] or plan["blocked"]
            or len(results) != len(plan["instances"]) or not statuses):
        return "incomplete"
    planned = plan.get("tasks", [])
    if planned and (set(planned) != {item.get("task") for item in tasks} or len(tasks) != len(planned)):
        return "incomplete"
    return "passed"


def _speed(results: list[dict[str, Any]]) -> dict[str, Any]:
    """只在同一台电脑、同一种方式之间比才有意义。"""
    found: dict[str, list[int]] = {}
    for result in results:
        for action in result["actions"]:
            if action["type"] == "chat.send" and action["status"] == "passed":
                found.setdefault(result["platform"], []).append(action["ms"])
    return {
        "clock": "monotonic", "what": "一次离线提问从发出到核对完，毫秒",
        **{name: {"count": len(times), "p50": round(statistics.median(times)), "max": max(times)} for name, times in found.items()},
    }


def build(run_id: str, plan: dict[str, Any], results: list[dict[str, Any]], tasks: list[dict[str, Any]], started: str, ms: int, cleaned: bool, cancelled: bool = False, coverage: dict[str, Any] | None = None) -> dict[str, Any]:
    actions = [action["status"] for result in results for action in result["actions"]]
    failures = [
        {"caseId": item["caseId"], "platform": item["platform"], "attempt": item["attempt"], **item["failure"], "evidenceRoot": item["evidence"],
         "rerun": f"python3 scripts/test_system.py reproduce --run {run_id} --failure {number}"}
        for number, item in enumerate((item for item in results if item["failure"]), start=1)
    ]
    report = {
        "schemaVersion": "1.0", "runId": run_id, "overall": overall(plan, results, tasks, cleaned, cancelled), "startedAt": started, "finishedAt": now(), "durationMs": ms,
        "app": plan["app"], "environment": {
            "os": platform.platform(), "python": platform.python_version(), "browser": next((item["browser"] for item in results if item.get("browser")), None), "isolated": True,
        },
        "plan": {key: value for key, value in plan.items() if key not in ("app", "instances")},
        "scenarios": _counts([item["status"] for item in results] + ["unverified"] * (len(plan["instances"]) - len(results))),
        "actions": _counts(actions, extra=True), "coverage": coverage or {},
        "model": {
            **{key: sum(item["model"][key] for item in results) for key in ("logicalCalls", "physicalCalls", "externalCalls")},
            "cost": {"currency": "CNY", "actual": 0, "note": "离线替身，没有真的调用过模型"},
        },
        "performance": _speed(results),
        "cases": [{key: value for key, value in item.items() if key != "final"} for item in results], "tasks": tasks, "failures": failures,
        "cleanup": {"status": "passed" if cleaned else "failed"},
    }
    if wrong := problems(report, load("report.schema.json")):
        raise ValueError("报告自己的格式不对：" + "；".join(wrong[:5]))
    return report


def compare(report: dict[str, Any], base: dict[str, Any] | None) -> dict[str, Any]:
    """和上一次逐条配对。少了的不当作变好，没有上一次就直说。"""
    if base is None:
        return {"status": "no_comparable_baseline"}
    if base["plan"]["mode"] != report["plan"]["mode"]:
        return {"status": "no_comparable_baseline", "reason": "两次运行的模型方式不同"}
    if base["plan"].get("manifest") != report["plan"].get("manifest"):
        return {"status": "no_comparable_baseline", "reason": "样本版本不同"}

    def key(item):
        attempt = item.get("attempt", "a1")
        tail = "" if attempt == "a1" else f" {attempt}"
        return f"{item['caseId']} {item['platform']}{tail}"
    before, after = {key(item): item for item in base["cases"]}, {key(item): item for item in report["cases"]}
    both = before.keys() & after.keys()
    consistent = {name for name in both if before[name]["digest"] == after[name]["digest"]}
    return {
        "status": "compared", "baselineRun": base["runId"], "baselineVersion": base["app"],
        "regressions": sorted(name for name in consistent if before[name]["status"] == "passed" and after[name]["status"] == "failed"),
        "improvements": sorted(name for name in consistent if before[name]["status"] == "failed" and after[name]["status"] == "passed"),
        "unverified": sorted(name for name in consistent if {before[name]["status"], after[name]["status"]} - {"passed", "failed"}),
        "added": sorted(after.keys() - before.keys()), "missing": sorted(before.keys() - after.keys()),
        "changedCases": sorted(name for name in both if before[name]["digest"] != after[name]["digest"]),
    }


def find(root: Path, run_id: str) -> dict[str, Any]:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", run_id):
        raise ValueError("运行编号无效")
    folder = inside(root / run_id, root)
    path = inside(folder / "report.json", folder)
    if not path.is_file() or path.stat().st_size > 100_000_000:
        raise ValueError(f"没有这次运行的有效报告：{run_id}")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("runId") != run_id or problems(data, load("report.schema.json")):
        raise ValueError("报告的编号或格式无效")
    for failure in data["failures"]:
        inside(Path(failure["evidenceRoot"]) / "failure" / (failure["actionId"] + ".png"), folder)
    return data


def same_failure(first: dict[str, Any], again: dict[str, Any] | None) -> bool:
    """同一个毛病：同一步、同一项检查、同一层，对不上的地方也是同一类。不是“随便哪里又错了”。"""
    if not again:
        return False
    kind = lambda item: "".join("#" if letter.isdigit() else letter for letter in item["path"].split(".")[0])  # noqa: E731
    return all(first[part] == again[part] for part in ("actionId", "checkId", "layer")) and kind(first) == kind(again)
