"""验证范围、复跑与子套件隔离。全部使用临时记录与微型本机命令。"""
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from testing.runner import cli, tasks
from testing.runner.executor import _one
from testing.runner.report import build, compare, overall
from testing.tests.test_report import a_plan, result
from testing.drivers.http_driver import Refused


def test_child_tasks_never_share_user_credentials_ports_or_browser_recordings(tmp_path, monkeypatch):
    private = ("DEEPSEEK_API_KEY", "OPENAI_API_KEY", "MODEL_SETTINGS_PATH", "DATABASE_URL", "HTTP_PROXY",
               "PYTHONPATH", "SHELL", "NODE_OPTIONS", "MINDNOVA_LIVE_LEDGER")
    for key in private:
        monkeypatch.setenv(key, "forbidden")
    monkeypatch.setenv("MINDNOVA_RECORD_DIR", "parent")
    env = tasks.environment("browser", tmp_path)
    assert env["MINDNOVA_E2E_VIDEO"] == "on"
    assert env["E2E_PAGE_PORT"] != env["E2E_ENGINE_PORT"]
    assert env["MINDNOVA_RECORD_DIR"] == str(tmp_path) and env["ENV_FILE"] == ""
    assert not set(private) & env.keys()
    assert Path(tasks.environment("runner", tmp_path)["TMPDIR"]) == tmp_path / "independent"
    monkeypatch.delenv("MINDNOVA_RECORD_DIR")
    assert "MINDNOVA_RECORD_DIR" not in tasks.environment("rules", tmp_path)
    assert "MINDNOVA_E2E_VIDEO" not in tasks.environment("browser", tmp_path)


@pytest.mark.parametrize("record", [False, True])
def test_recording_needs_explicit_opt_in(root, monkeypatch, record):
    monkeypatch.setenv("MINDNOVA_RECORD_DIR", "unrelated")
    captured = []
    monkeypatch.setattr(cli, "_start", lambda *_: captured.append(os.getenv("MINDNOVA_RECORD_DIR")) or 0)
    flags = ["--record"] if record else []
    assert cli.main(["run", "--suite", "smoke", "--root", str(root), *flags]) == 0
    assert captured == [str(root.resolve()) if record else None]
    assert os.environ["MINDNOVA_RECORD_DIR"] == "unrelated"


@pytest.mark.parametrize("output,code,count,status", [
    ("2 passed", 0, 2, "passed"), ("2 passed", 1, 2, "failed"), ("0 passed", 0, 0, "failed"),
    ("2 passed, 1 skipped", 0, 2, "unverified"), ("2 passed, 1 flaky", 0, 2, "unverified"),
    ("0 skipped, 12 passed", 0, 12, "passed"), ("No tests", 0, None, "failed"),
])
def test_status_matches_exit_test_count_and_skips(tmp_path, monkeypatch, output, code, count, status):
    file = tmp_path / "small.py"
    file.write_text(f"print('Bearer '+'private_test_marker')\nprint({output!r})\nraise SystemExit({code})")
    monkeypatch.setitem(tasks.TASKS, "small", tasks.Task("临时检查", [sys.executable, str(file)], counted=r"(\d+) passed"))
    got = tasks.run_task("small", tmp_path)
    assert (got["status"], got["count"]) == (status, count)
    record = tmp_path / "small"
    text = (tmp_path / "small.log").read_text()
    events = [json.loads(row) for row in (record / "timeline.jsonl").read_text().splitlines()]
    assert "private_test_marker" not in text and "[已遮盖]" in text
    assert "".join(row[1] for row in events) == text
    assert json.loads((record / "status.json").read_text())["state"] == status


def test_timeout_and_unavailable_platform_never_look_successful(tmp_path, monkeypatch):
    block = [sys.executable, "-c", "import time; print('1 passed',flush=True); time.sleep(60)"]
    monkeypatch.setitem(tasks.TASKS, "slow", tasks.Task("未退出", block, timeout=.3, counted="(1) passed"))
    assert tasks.run_task("slow", tmp_path)["status"] == "failed"
    assert json.loads((tmp_path / "slow/status.json").read_text())["exit"] == 124
    monkeypatch.setitem(tasks.TASKS, "other", tasks.Task("异机", block, timeout=.3, only="unavailable"))
    assert tasks.run_task("other", tmp_path)["status"] == "unverified"
    assert not (tmp_path / "other").exists()


def test_new_format_distinguishes_conflicts_with_the_same_http_status(monkeypatch):
    import testing.runner.executor as executor
    monkeypatch.setattr(executor, "after", lambda *args: [])
    b = SimpleNamespace(resolve=lambda value: value)
    step = {"type": "chat.repeat", "id": "A1", "input": {"text": "q", "requestId": "qid"},
            "refused": 409, "refusedCode": "request_reused"}
    def refuse(*args):
        raise Refused(409, {"code": reason})
    run = SimpleNamespace(b=b, api=SimpleNamespace(ask=refuse))
    reason = "request_reused"
    assert _one(run, step, "api") == ("business", [])
    reason = "busy"
    layer, failures = _one(run, step, "api")
    assert layer == "business" and len(failures) == 1 and "busy" in str(failures[0])


def test_retry_selects_only_failing_pairs_and_registered_subtasks():
    source = dict(runId="r1", plan={"suite":"full-offline", "tasks":["rules","runner"]}, tasks=[
        {"task":"rules", "status":"passed"}, {"task":"runner", "status":"failed"}], failures=[])
    only = cli._retry_plan(source)
    assert only["tasks"] == ["runner"] and only["instances"] == [] and not only["budget"]["logicalCalls"]
    for item in ("CORE-BRANCH-001", "GRAPH-H05"):
        source["failures"].append({"caseId":item, "platform":"api" if item.startswith("CORE") else "browser"})
    pairs = cli._retry_plan(source)
    assert pairs["tasks"] == ["runner"] and len(pairs["instances"]) == 2
    assert all(case["platform"] == fail["platform"] for case, fail in zip(pairs["instances"], source["failures"]))
    source["tasks"][1]["task"] = "native"
    with pytest.raises(ValueError, match="未登记"):
        cli._retry_plan(source)


def test_skipped_missing_changed_or_unmatched_cannot_be_improvements():
    assert overall(a_plan(tasks=["rules"]), [result()], [], True) == "incomplete"
    assert overall(a_plan(), [result(status="skipped")], [], True) == "incomplete"
    before = build("r0", a_plan(), [result(status="failed")], [], "t", 0, True)
    after = build("r1", a_plan(), [{**result(), "digest":"changed"}], [], "t", 0, True)
    diff = compare(after, before)
    assert not diff["improvements"] and diff["changedCases"] == ["X-1 api"]
    after["plan"]["mode"] = "replay"
    assert compare(after, before)["status"] == "no_comparable_baseline"


@pytest.mark.parametrize("options", [
    ["run","--mode","replay","--size","large"], ["run","--suite","stress","--platform","api"],
    ["run","--mode","replay","--times","2"], ["run","--jobs","0"], ["run","--rate","1.2"],
    ["run","--suite","stress","--seed","-5"], ["gallery"],
])
def test_bad_options_cannot_start_anything_or_leak_recorder_paths(root, monkeypatch, options):
    monkeypatch.setenv("MINDNOVA_RECORD_DIR", "prior")
    monkeypatch.setattr(cli, "run_plan", lambda *args: pytest.fail("不应该开始"))
    assert cli.main([*options, "--root", str(root)]) == 3
    assert os.environ["MINDNOVA_RECORD_DIR"] == "prior"
