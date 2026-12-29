"""本机回放必须能导出只含命令的记录，保留失败和时间戳，又不能捎带临时库和凭据。"""
import hashlib
import json
import re
from base64 import b64encode
from pathlib import Path

import pytest

from testing.recording.library import clean, collect
from testing.recording.theater import render, save
from testing.recording.transcript import active, transcript
from testing.runner.cli import main
from testing.runner.tasks import TASKS


def run(root: Path, key="offline", exit_code=0):
    directory = root / key
    directory.mkdir(parents=True)
    (directory / "status.json").write_text(json.dumps({
        "name":key, "exit":exit_code, "at":"2026-12-26T01:10:00.000Z", "command":["python3", "demo.py"],
        "seconds":.2,
    }))
    out = "问题 </script><img src=x onerror=bad()>\nAuthorization: Bearer hidden_value\n"
    (directory / "console.log").write_text(out)
    (directory / "timeline.jsonl").write_text(json.dumps([.17, out]) + "\n")
    return directory


@pytest.mark.parametrize("prefix", [
    "Authorization: Bearer ", "authorization: basic ", "Bearer ", 'api_key="', "password = '", "--api-key ", "access_token=",
])
def test_secret_marker_is_not_embedded(prefix):
    end = prefix[-1] if prefix[-1] in "\"'" else ""
    value = "hidden_value with spaces" if end else "hidden_value"
    assert clean(prefix + value + end + "\n下一步").endswith("[已遮盖]" + end + "\n下一步")
    assert "hidden_value" not in clean(prefix + value + end)
    assert "hidden_value" not in clean("sk-" + "hidden_value" * 3)


def test_export_keeps_failure_log_and_inert_text_but_never_database_or_symlink(tmp_path):
    raw, dest = tmp_path / "runs", tmp_path / "output"
    first = run(raw)
    second = run(raw, "interrupted", 4)
    run(raw, "failed", 1)
    (second / "secret.db").write_text("NOT_ALLOWED")
    (second / "model.json").write_text("NOT_ALLOWED")
    (second / "trace.zip").write_text("NOT_ALLOWED")
    (second / "report.png").symlink_to(second / "secret.db")
    (raw / "via_link").symlink_to(first, target_is_directory=True)
    result = save(raw, dest, {}, ready=False)
    assert result["counts"]["video"] == 0 and result["counts"]["native"] == 0
    assert result["counts"]["console"] == 3 and not result["counts"]["pictures"]
    assert {r["status"] for r in result["runs"]} == {"passed", "cancelled", "failed"}
    for trial in result["runs"]:
        assert trial["logs"][0]["events"][0][0] == .17
    for file in dest.rglob("*"):
        if file.is_file():
            assert "NOT_ALLOWED" not in file.read_text() and "hidden_value" not in file.read_text()
    html = (dest / "测试回放.html").read_text()
    assert html == render(result) and "</script><img" not in html
    script = re.findall(r"<script>(.*?)</script>", html, re.S)[-1]
    key = b64encode(hashlib.sha256(script.encode()).digest()).decode()
    assert f"script-src 'sha256-{key}'" in html and "connect-src 'none'" in html


def test_incomplete_child_is_labelled_and_invalid_subsuite_names_never_form_commands(tmp_path):
    raw, dest = tmp_path / "raw", tmp_path / "library"
    case = run(raw)
    child = run(case / "tasks", "backend")
    status = child / "status.json"
    data = json.loads(status.read_text())
    status.write_text(json.dumps({**data, "state": "unverified"}))
    db = collect(raw, dest, {})
    assert db["runs"][0]["items"][-1]["state"] == "unverified"
    assert all(isinstance(task.command, list) for task in TASKS.values())


def test_running_job_does_not_hide_older_completed_runs(tmp_path):
    raw, dest = tmp_path / "raw", tmp_path / "library"
    run(raw, "completed")
    unfinished = run(raw, "running")
    (unfinished / "status.json").write_text('{"name":"running"}')
    db = collect(raw, dest, {})
    assert db["unfinished"] == ["running"]
    assert db["counts"]["runs"] == 1


def test_the_same_command_has_an_independent_transcript_on_each_run(tmp_path):
    report = dict(plan={"suite":"smoke", "mode":"fake"})
    for key in ("first", "second"):
        folder = tmp_path / key
        folder.mkdir()
        with transcript(["run", "--suite", "smoke"], True):
            print(f"start {key}")
            print("Authorization: Bearer hidden_value")
            active.get().save(folder, report, 0)
            print("later")
            active.get().save(folder, report, 0)
        assert active.get() is None
        output = (folder / "console.log").read_text()
        assert key in output and "hidden_value" not in output and "later" not in output
        assert len((folder / "timeline.jsonl").read_text().splitlines()) >= 2


def test_empty_gallery_is_invalid_even_without_ffmpeg(root, monkeypatch):
    monkeypatch.setattr("testing.runner.cli.shutil.which", lambda _: None)
    assert main(["gallery", "--root", str(root)]) == 3
    run(root)
    assert main(["gallery", "--root", str(root)]) == 2
    assert not (root / "gallery/测试回放.html").exists()


def test_gallery_needs_no_external_service_and_reopening_does_not_replace_the_log(root, monkeypatch):
    monkeypatch.setattr("testing.runner.cli.shutil.which", lambda _: "/only/a/probe")
    trial = run(root)
    before = (trial / "status.json").read_bytes()
    assert main(["gallery", "--root", str(root)]) == 0
    assert (root / "gallery/测试回放.html").is_file()
    assert (trial / "status.json").read_bytes() == before


def test_nested_self_checks_and_linked_logs_are_not_exported(tmp_path):
    raw, dest = tmp_path / "recordings", tmp_path / "library"
    sample = run(raw)
    runner = run(sample / "runs" / "123" / "tasks", "runner")
    nested = run(runner / "independent" / "fixture" / "tasks", "incomplete")
    for filename in ["playwright.json", "report.json", "fake.png"]:
        (nested / filename).write_text("expected to be malformed")
    (runner / "console.log").unlink()
    (runner / "console.log").symlink_to(nested / "report.json")
    (runner / "report.json").symlink_to(nested / "report.json")
    db = collect(raw, dest, {})
    assert [log["name"] for log in db["runs"][0]["logs"]] == ["offline", "runner"]
    assert db["counts"]["pictures"] == db["counts"]["reports"] == 0
    assert not any("malformed" in f.read_text() for f in dest.rglob("*.txt"))


def test_report_sanitizing_keeps_structure_and_quoted_values():
    from testing.recording.redact import clean_json

    result = clean_json({"headers": [{"Authorization": "hidden_value"}], "done": True, "elapsed": 3.5,
                         "input": 'api-key="hidden_value with spaces"\n新的操作', "password": "hidden_value"})
    assert "hidden_value" not in json.dumps(result)
    assert result == {"headers": [{"Authorization": "[已遮盖]"}], "done": True, "elapsed": 3.5,
                      "input": 'api-key="[已遮盖]"\n新的操作', "password": "[已遮盖]"}


def test_redaction_does_not_hide_a_pytest_result_when_the_name_ends_with_authorization():
    line = "tests/test_capsule_references.py::test_requires_fresh_authorization PASSED [ 14%]\n"
    assert clean(line) == line
    assert "hidden_value" not in clean("VENDOR_API_KEY=hidden_value")
    assert "hidden_value" not in clean("--authorization hidden_value")
    assert "hidden_value" not in clean('{"accessToken": "hidden_value"}')


def test_export_omits_machine_names_and_internal_test_media(tmp_path):
    from testing.recording.media import videos

    raw, dest = tmp_path / "raw", tmp_path / "portable"
    folder = run(raw)
    fake = folder / "independent" / "mock" / "evidence"
    fake.mkdir(parents=True)
    (fake / "main.webm").write_bytes(b"not a recording")
    assert list(videos(folder)) == []
    log = "/Users/mn-test-user/Documents/Example.log\nC:\\Users\\tester42\\MyLog.txt\n"
    log += "/private/var/folders/ab/comp-id-1234/T/work-temp/record.json\n"
    (folder / "timeline.jsonl").write_text(json.dumps([.17, log]) + "\n")
    (folder / "console.log").write_text(log)
    detail = save(raw, dest, {}, ready=False)
    shown = detail["runs"][0]["logs"][0]["events"][0][1]
    assert "Example.log" in shown and "MyLog.txt" in shown and "record.json" in shown
    for file in dest.rglob("*"):
        if file.is_file():
            for name in ("mn-test-user", "tester42", "comp-id-1234"):
                assert name not in file.read_text()
    assert (folder / "console.log").read_text() == log


def test_collector_exports_only_pngs_and_skips_self_check_artifacts(tmp_path):
    raw, output = tmp_path / "raw", tmp_path / "gallery"
    folder = run(raw)
    (folder / "not-a-picture.png").write_bytes(b"not a screenshot")
    (folder / "independent").mkdir()
    (folder / "independent" / "mock.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    summary = collect(raw, output, {})
    assert summary["counts"]["pictures"] == 0


def test_log_paths_and_owner_fields_are_portable_without_losing_status():
    from testing.recording.redact import portable

    sample = ("client-loopback verified qemu-syst 1234 sample-user 30u IPv6\n"
              "FAILED /private/var/folders/ht/id/T/pytest-of-sample-user/pytest-0/tmp/a.json\n"
              r'D:\Users\Sample User\AppData\test-path')
    shown = portable(sample)
    assert "sample-user" not in shown and "Sample User" not in shown
    assert "1234" in shown and "30u IPv6" in shown and "pytest-0/tmp/a.json" in shown
    assert "FAILED" in shown and "AppData" in shown
    assert portable(shown) == shown


def test_agent_observations_are_separate_from_fixed_acceptance_and_escaped(tmp_path):
    raw, dest = tmp_path / "experiments", tmp_path / "portable"
    sample = run(raw) / "agent-123"
    sample.mkdir()
    report = {
        "runId": sample.name, "mode": "fake", "status": "passed", "platform": "browser",
        "plan": {"suite": "virtual", "steps": ["region.create"]}, "objects": {},
        "business": "unverified", "logicalCalls": 0, "externalCalls": 0,
        "checks": [{"type": "region.create", "id": "A01", "driver": "ui", "status": "passed"}],
        "evidence": ["steps/main.webm"], "draft": None,
    }
    (sample / "report.json").write_text(json.dumps(report))
    (sample / "nested").mkdir()
    (sample / "nested/report.json").write_text('{"runId":"1","plan":"just a sample"}')
    library = save(raw, dest, {}, ready=False)
    assert not library["acceptance"]
    item, = library["runs"][0]["reports"]
    page = (dest / "测试记录/报告" / (item["path"] + ".html")).read_text()
    assert "虚节点" in item["title"] and "业务语义未验证" in page and "A01" in page
    assert item["actions"]["passed"] == 1 and "外部请求" in page
    assert "script" not in page and "http:" not in page
    report["checks"][0]["type"] = "<svg onload=bad()>"
    report["status"] = "failed"
    (sample / "report.json").write_text(json.dumps(report))
    again = save(raw, dest, {}, ready=False)
    assert again["runs"][0]["status"] == "observed"
    assert "<svg" not in (dest / "测试记录/报告" / (item["path"] + ".html")).read_text()
