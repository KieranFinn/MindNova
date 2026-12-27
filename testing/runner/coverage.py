"""每项功能要在七个方面都有证据。没登记的、这次没跑到的，分开数，不混进“通过”。"""

import json
from typing import Any

from testing.runner.sandbox import ROOT

FILE = ROOT / "testing" / "coverage" / "obligations.json"
# 证据写在哪，由哪一项现成的检查来跑
PLACES = {
    "backend": (ROOT / "backend" / "tests", "backend"), "browser": (ROOT / "frontend" / "e2e", "browser"),
    "unit": (ROOT / "frontend" / "tests" / "unit", "unit"), "native": (ROOT / "desktop" / "Tests", "native"),
    "runner": (ROOT / "testing" / "tests", "runner"),
}


def load() -> dict[str, Any]:
    return json.loads(FILE.read_text(encoding="utf-8"))


def missing(known_cases: set[str]) -> list[str]:
    """指着不存在的案例或测试文件的，都是假证据。"""
    found = []
    for feature, item in load()["features"].items():
        for dimension in load()["dimensions"]:
            for proof in item[dimension]:
                kind, name = proof.split(":", 1)
                there = name in known_cases if kind == "case" else kind in PLACES and (PLACES[kind][0] / name).is_file()
                if not there:
                    found.append(f"{feature}.{dimension}：{proof}")
    return found


def measure(results: list[dict[str, Any]], tasks: list[dict[str, Any]]) -> dict[str, Any]:
    cases: dict[str, list[str]] = {}
    for result in results:
        cases.setdefault(result["caseId"], []).append(result["status"])
    ran = {item["task"]: item["status"] for item in tasks if item["status"] in ("passed", "failed")}

    def outcome(proof: str) -> str | None:
        kind, name = proof.split(":", 1)
        if kind != "case":
            return ran.get(PLACES[kind][1]) if (PLACES[kind][0] / name).is_file() else None
        statuses = cases.get(name)
        if not statuses or any(s not in ("passed", "failed") for s in statuses):
            return None
        return "failed" if "failed" in statuses else "passed"

    book = load()
    totals = {"applicable": 0, "registered": 0, "executed": 0, "passed": 0}
    by_feature: dict[str, dict[str, str]] = {}
    for feature, item in book["features"].items():
        row = by_feature.setdefault(feature, {})
        for dimension in book["dimensions"]:
            totals["applicable"] += 1
            outcomes = [value for proof in item[dimension] if (value := outcome(proof))]
            totals["registered"] += bool(item[dimension])
            totals["executed"] += bool(outcomes)
            good = bool(outcomes) and "failed" not in outcomes
            totals["passed"] += good
            row[dimension] = "passed" if good else "failed" if outcomes else "unverified" if item[dimension] else "none"
    summary = f"{len(book['features'])} 项功能、{len(book['dimensions'])} 个方面，共 {totals['applicable']} 项要有证据：已登记 {totals['registered']}，这次跑到 {totals['executed']}，通过 {totals['passed']}"
    return {**totals, "features": by_feature, "summary": summary, "dimensions": book["dimensions"],
            "names": {feature: data["name"] for feature, data in book["features"].items()}}
