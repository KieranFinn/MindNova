"""清理策略只对 tmp_path 里的合成结果生效。"""
import json
import os
import sys
import time

import pytest

from scripts import clean_test_runs as clean

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="Mac 的检查目录")


def stamp(path, days=4):
    when = time.time() - days * clean.DAY
    for item in [*path.rglob("*"), path]:
        if not item.is_symlink():
            os.utime(item, (when, when))


def failure(tmp_path, name="sample"):
    path = tmp_path / ("mindnova-check-" + name)
    (path / "browser").mkdir(parents=True)
    (path / ".mindnova-failed").write_text("feature")
    (path / "browser/test-failed-1.png").touch()
    stamp(path)
    return path


def test_dry_run_and_retention(tmp_path, monkeypatch):
    p = failure(tmp_path)
    fresh = failure(tmp_path, "recent")
    stamp(fresh, 2)
    monkeypatch.setattr(clean, "busy", lambda _: False)
    assert clean.sweep(tmp_path) == 1 and p.exists()
    assert clean.sweep(tmp_path, True) == 1 and fresh.exists() and not p.exists()
    assert clean.sweep(tmp_path, True) == 0


def test_skip_open_pinned_unknown_and_link(tmp_path, monkeypatch):
    opened = failure(tmp_path)
    pinned = failure(tmp_path, "pinned")
    (pinned / "browser/.keep").touch()
    stamp(pinned)
    unknown = failure(tmp_path, "random")
    (unknown / ".mindnova-failed").unlink()
    stamp(unknown)
    linked = failure(tmp_path, "linked")
    (linked / "browser/files").symlink_to(unknown, target_is_directory=True)
    stamp(linked)
    monkeypatch.setattr(clean, "busy", lambda path: path == opened)
    assert clean.sweep(tmp_path, True) == 0
    assert all(p.exists() for p in (opened, pinned, unknown, linked))


def test_only_finished_default_offline_reports(tmp_path, monkeypatch):
    paths = []
    for i, (suite, mode, status) in enumerate([
        ("regression", "fake", "passed"), ("smoke", "fake", "failed"),
        ("regression", "live", "passed"), ("full-offline", "fake", "passed"),
        ("smoke", "fake", "running"), ("smoke", "fake", "passed")
    ]):
        folder = tmp_path / "mindnova-tests" / f"20261220-010000-000{i}"
        folder.mkdir(parents=True)
        paths.append(folder)
        (folder / "report.json").write_text(json.dumps({
            "runId": folder.name, "overall": status, "finishedAt": "2026-12-20T01:00:00Z",
            "plan": {"suite": suite, "mode": mode}, "cleanup": {"status": "passed"}
        }))
        if i == 5:
            (folder / "status.json").touch()
        stamp(folder, 2)
    monkeypatch.setattr(clean, "busy", lambda _: False)
    assert clean.sweep(tmp_path, True) == 1
    assert not paths[0].exists() and all(p.exists() for p in paths[1:])
