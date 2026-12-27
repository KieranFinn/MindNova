"""报告不许把没测的说成通过，也不许被里面的文字骗去执行什么。"""

import json

import pytest

from testing.runner import coverage, plan
from testing.runner.case import all_cases
from testing.runner.cli import main
from testing.runner.page import render
from testing.runner.report import build, compare, overall, same_failure


def result(name="X-1", status="passed", platform="api", failure=None):
    actions = [{"id": "A01", "type": "chat.send", "status": status, "ms": 12, "note": ""}, {"id": "A02", "type": "node.select", "status": "not_applicable", "reason": "没有界面"}]
    return {
        "caseId": name, "title": name, "platform": platform, "attempt": "a1", "digest": "d", "status": status, "actions": actions, "failure": failure, "evidence": "/nowhere",
        "durationMs": 10, "model": {"logicalCalls": 1, "physicalCalls": 0, "externalCalls": 0},
    }


def a_plan(count=1, **more):
    return {"suite": "s", "mode": "fake", "instances": [{}] * count, "tasks": [], "leftOut": [], "missingPlatforms": [], "blocked": [], "budget": {}, "app": {"version": "1", "commit": "c", "worktreeDigest": "clean"}, **more}


FAILURE = {
    "actionId": "A01", "type": "chat.send", "layer": "business", "checkId": "db.state", "path": "nodes.node.b.title", "expected": "甲", "actual": "<script>alert(1)</script>",
    "all": ["<img src=x onerror=alert(1)>"], "evidence": [], "lastGoodAction": None,
}


def test_only_everything_done_counts_as_passed():
    good = [result()]
    assert overall(a_plan(), good, [], True) == "passed"
    assert overall(a_plan(2), good, [], True) == "incomplete"  # 有一个没跑到
    assert overall(a_plan(missingPlatforms=["windows"]), good, [], True) == "incomplete"
    assert overall(a_plan(blocked=["没有 Node"]), [], [], True) == "incomplete"
    assert overall(a_plan(0), [], [], True) == "incomplete"  # 什么都没跑，不算通过
    assert overall(a_plan(), good, [{"status": "unverified"}], True) == "incomplete"
    assert overall(a_plan(missingPlatforms=["windows"]), [result(status="failed")], [], True) == "failed"
    assert overall(a_plan(), good, [], False) == "failed"  # 没清理干净


def test_the_numbers_add_up_and_the_page_is_inert():
    report = build("r1", a_plan(3), [result(), result("X-2", "failed", failure=FAILURE)], [], "t", 5, True, coverage={"summary": "一句话"})
    for part in ("scenarios", "actions"):
        counts = report[part]
        assert counts["planned"] == counts["passed"] + counts["failed"] + counts["skipped"] + counts["unverified"]
    assert report["scenarios"] == {"planned": 3, "passed": 1, "failed": 1, "skipped": 0, "unverified": 1}
    assert report["actions"]["notApplicable"] == 2
    assert report["failures"][0]["rerun"].endswith("reproduce --run r1 --failure 1")
    html = render({**report, "comparison": compare(report, None)})
    assert "<script" not in html and "onerror=alert" not in html.replace("&lt;img src=x onerror=alert", "")
    assert "default-src 'none'" in html and "http" not in html.replace("http-equiv", "")


def test_comparing_never_calls_a_missing_case_an_improvement():
    before = build("r0", a_plan(3), [result("A-1"), result("A-2", "failed", failure=FAILURE), result("A-3")], [], "t", 5, True)
    after = build("r1", a_plan(3), [result("A-1", "failed", failure=FAILURE), result("A-2"), result("A-4")], [], "t", 5, True)
    found = compare(after, before)
    assert (found["regressions"], found["improvements"], found["added"], found["missing"]) == (["A-1 api"], ["A-2 api"], ["A-4 api"], ["A-3 api"])
    assert compare(after, None) == {"status": "no_comparable_baseline"}


def test_another_error_is_not_the_same_error():
    assert same_failure(FAILURE, {**FAILURE, "actual": "别的编号"})
    assert not same_failure(FAILURE, {**FAILURE, "checkId": "ui.title"})
    assert not same_failure(FAILURE, {**FAILURE, "actionId": "A09"})
    assert not same_failure(FAILURE, None)


def test_every_case_is_listed_and_every_proof_exists():
    assert set(plan.catalog()["cases"]) == set(all_cases())
    assert coverage.missing(set(all_cases())) == []


def test_plans_say_what_cannot_be_tested():
    full = plan.build("full-offline")
    assert {"windows", "android"} <= set(full["missingPlatforms"]) and full["tasks"][0] == "rules" and full["budget"]["externalCalls"] == 0
    assert {item["caseId"] for item in plan.build("smoke")["instances"]} == {"CORE-BRANCH-001"}
    capsule = {item["caseId"] for item in plan.build(features=["capsule"])["instances"]}
    assert {"CORE-JOURNEY-001", "FAULT-S02"} <= capsule and "CORE-BRANCH-001" not in capsule
    assert len(plan.build(cases=["CORE-BRANCH-001"], platforms=["api"], times=2)["instances"]) == 2
    with pytest.raises(ValueError):
        plan.build("everything")


def test_the_command_line_answers_with_codes(root, capsys):
    assert main(["plan", "--suite", "smoke", "--root", str(root)]) == 0
    assert json.loads(capsys.readouterr().out)["capabilities"]["routes"] > 30
    assert main(["run", "--case", "NOPE-1", "--root", str(root)]) == 3
    assert main(["report", "--run", "没有过", "--root", str(root)]) == 3
    assert main(["run", "--case", "CORE-BRANCH-001", "--platform", "api", "--times", "2", "--root", str(root)]) == 0
    run = next(path for path in root.iterdir() if path.name != "pages")
    assert (run / "report.html").is_file() and json.loads((run / "report.json").read_text())["overall"] == "passed"
    assert main(["report", "--run", run.name, "--compare", run.name, "--root", str(root)]) == 0


def test_failure_screenshot_requires_a_bounded_source_and_a_real_image(tmp_path):
    from base64 import b64decode

    root = tmp_path / "case-01"
    proof = root / "evidence"
    capture = proof / "failure"
    capture.mkdir(parents=True)
    png = b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lmwoAAAAASUVORK5CYII=")
    source = capture / "A01.png"
    source.write_bytes(png)
    item = {**result("X-1", "failed", failure=FAILURE), "evidence": str(proof)}
    report = build("r1", a_plan(), [item], [], "t", 5, True)
    assert "data:image/png" not in render(report)
    assert "data:image/png" in render(report, root)
    assert "data:image/png" not in render(report, tmp_path / "case-02")
    source.write_bytes(b"not a png")
    assert "data:image/png" not in render(report, root)
    source.unlink()
    other = tmp_path / "other.png"
    other.write_bytes(png)
    source.symlink_to(other)
    assert "data:image/png" not in render(report, root)
    assert "data:image/png" not in render({**report, "failures": [{**report["failures"][0], "actionId": str(other.with_suffix(""))}]}, root)
