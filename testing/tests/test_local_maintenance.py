"""隔离核对临时目录和安装备份。正式数据、安装目录均不参与。"""
import json
import os
import sys
import time

import pytest

from desktop import rollback
from scripts import clean_test_runs as clean

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="Mac 本机维护")


def test_scratch_lifecycle(tmp_path, monkeypatch):
    monkeypatch.setattr(clean, "busy", lambda path: False)
    command = [sys.executable, "-I", "-B", "-c",
               "import os,pathlib; p=pathlib.Path(os.environ['MINDNOVA_WORK_DIR']);"
               "assert str(p)==os.environ['TMPDIR']; (p/'check').touch()"]
    assert clean.managed_run(tmp_path, command) == 0
    assert not list(tmp_path.iterdir())
    command[-1] += ";raise SystemExit(7)"
    assert clean.managed_run(tmp_path, command) == 7
    assert not clean.sweep(tmp_path, True)
    failed = next(tmp_path.iterdir())
    later = time.time() + 4 * clean.DAY
    monkeypatch.setattr(clean.time, "time", lambda: later)
    assert clean.sweep(tmp_path, True) == 1 and not failed.exists()


def test_scheduled_retry_only_for_complete_owned_work(tmp_path, monkeypatch):
    monkeypatch.setattr(clean, "busy", lambda path: True)
    assert not clean.managed_run(tmp_path, [sys.executable, "-I", "-B", "-c", "pass"])
    folder = next(tmp_path.iterdir())
    stray = tmp_path / "mindnova-dev-12345678"
    stray.mkdir()
    (stray / clean.DONE).write_bytes((folder / clean.DONE).read_bytes())
    monkeypatch.setattr(clean, "busy", lambda path: False)
    assert clean.sweep(tmp_path, True) == 1
    assert stray.exists() and not folder.exists()


@pytest.mark.parametrize("name", [".keep", "Android-sdk", "release.apk", "draft.mov", "录制.webm",
                                   "deep_mind.db", "outputs", ".git", "timeline.jsonl", "backup.dmg"])
def test_protected_work(tmp_path, monkeypatch, name):
    monkeypatch.setattr(clean, "busy", lambda path: False)
    folder = tmp_path / "mindnova-dev-abcdefgh"
    folder.mkdir()
    (folder / clean.DONE).write_text(json.dumps(dict(clean.shape(folder), result=0)))
    (folder / name).touch()
    assert clean.sweep(tmp_path, True) == 0
    assert (folder / name).exists()


def bundle(root, number):
    path = root / f"开发安装前-1.21.0-20261229-18150{number}-abcdefgh"
    path.mkdir(mode=0o700)
    (path / rollback.SNAP).write_bytes(b"db")
    (path / "MindNova-1.21.0.app.zip").write_bytes(b"archive")
    marker = path / rollback.MARK
    stamp = time.time_ns() + number
    marker.write_text(json.dumps(dict(when=stamp, files=rollback.fingerprints(rollback.contents(path)))))
    os.utime(marker, ns=(stamp, stamp))
    return path


def test_only_validated_install_backups_rotate(tmp_path, monkeypatch):
    old, new = bundle(tmp_path, 1), bundle(tmp_path, 2)
    manual = tmp_path / "手工备份.db"
    manual.touch()
    copy = tmp_path / "升级前-1.20.2-20261229-170000"
    copy.mkdir()
    pinned = bundle(tmp_path, 0)
    (pinned / ".keep").touch()
    monkeypatch.setattr(rollback, "in_use", lambda p: True)
    assert rollback.rotate(tmp_path, new) == 0 and old.exists()
    monkeypatch.setattr(rollback, "in_use", lambda p: False)
    monkeypatch.setattr(rollback, "verify", lambda p: rollback.receipt(p))
    assert rollback.retry_rotation(tmp_path) == 1
    assert new.exists() and pinned.exists() and manual.exists() and copy.exists()
    assert not old.exists()


@pytest.mark.parametrize("issue", ["db", "archive", "foreign", "link"])
def test_suspect_new_backup_stops_cleanup(tmp_path, monkeypatch, issue):
    old, new = bundle(tmp_path, 1), bundle(tmp_path, 2)
    monkeypatch.setattr(rollback, "in_use", lambda p: False)
    if issue == "link":
        (new / rollback.SNAP).unlink()
        (new / rollback.SNAP).symlink_to(old / rollback.SNAP)
    elif issue == "foreign":
        (new / "other").touch()
    else:
        (new / (rollback.SNAP if issue == "db" else "MindNova-1.21.0.app.zip")).write_bytes(b"changed")
    with pytest.raises(ValueError):
        rollback.retry_rotation(tmp_path)
    assert old.exists() and new.exists()
