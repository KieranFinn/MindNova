"""离线核对本机检查入口。使用替身，不能启动真实应用或意外跑完整套件。"""
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="Mac 本机检查入口")


@pytest.fixture
def verify(tmp_path):
    root = tmp_path / "source"
    (root / "scripts").mkdir(parents=True)
    (root / "frontend/e2e").mkdir(parents=True)
    for name in ("sample", "adjacent"):
        (root / f"frontend/e2e/{name}.spec.ts").touch()
    shutil.copy(Path(__file__).parents[2] / "scripts/verify.sh", root / "scripts")
    (root / "scripts/test_system.py").write_text(
        'import os,sys\nassert "MINDNOVA_RECORD_DIR" not in os.environ\nprint(" ".join(sys.argv[1:]))\n')
    getconf = tmp_path / "getconf"
    getconf.write_text('#!/bin/bash\necho "$TMPDIR"\n')
    getconf.chmod(0o700)
    npm = tmp_path / "npm"
    npm.write_text("""#!/bin/bash
set -eu
if [[ -z "${MINDNOVA_RECORD_DIR:-}" ]]; then echo "$*"; exit 0; fi
echo "$* video=$MINDNOVA_E2E_VIDEO"
mkdir -p "$MINDNOVA_RECORD_DIR/browser"
touch "$MINDNOVA_RECORD_DIR/e2e.db" "$MINDNOVA_RECORD_DIR/browser/test-failed-1.png"
if [[ "$MINDNOVA_E2E_VIDEO" != off ]]; then touch "$MINDNOVA_RECORD_DIR/browser/sample.webm"; fi
exit "$FAKE_EXIT"
""")
    npm.chmod(0o700)

    def run(*args, code=0):
        env = dict(os.environ, PATH=f"{tmp_path}:{os.environ['PATH']}", TMPDIR=str(tmp_path),
                   MINDNOVA_RECORD_DIR=str(tmp_path / "unrelated"), FAKE_EXIT=str(code))
        return subprocess.run(["bash", "scripts/verify.sh", *args], cwd=root, env=env,
                              capture_output=True, text=True, timeout=10)
    return run


def test_daily_is_light_and_feature_is_scoped(verify, tmp_path):
    daily = verify()
    assert daily.returncode == 0 and "--suite smoke" in daily.stdout
    check = verify("--feature", "sample.spec.ts:3", "adjacent.spec.ts:8")
    assert check.returncode == 0 and "--no-deps" in check.stdout
    assert "e2e/sample.spec.ts:3 e2e/adjacent.spec.ts:8" in check.stdout
    assert check.stdout.count("video=off") == 1 and "--trace off" in check.stdout
    assert not list(tmp_path.glob("mindnova-check-*"))
    assert not list(tmp_path.rglob("*.webm")) and not (tmp_path / "unrelated").exists()


def test_recording_needs_selection_and_cleanup_is_local(verify, tmp_path):
    for args in [("--feature",), ("--demo",), ("--demo", ".*"), ("--mistake",),
                 ("--diagnose",), ("--diagnose", "sample.spec.ts", "adjacent.spec.ts")]:
        assert verify(*args).returncode != 0
    failed = verify("--feature", "sample.spec.ts", code=1)
    assert failed.returncode == 1
    assert list(tmp_path.rglob("*.png")) and not list(tmp_path.rglob("*.webm"))
    diagnosed = verify("--diagnose", "sample.spec.ts:3", code=1)
    assert diagnosed.returncode == 1 and "--trace retain-on-failure" in diagnosed.stdout
    assert "video=retain-on-failure" in diagnosed.stdout
    demo = verify("--demo", "sample.spec.ts:1")
    assert demo.returncode == 0 and "video=on" in demo.stdout
    assert len(list(tmp_path.rglob("*.webm"))) == 2
    assert len(list(tmp_path.rglob(".keep"))) == 1
    assert sorted(p.read_text().strip() for p in tmp_path.rglob(".mindnova-failed")) == ["diagnose", "feature"]
    assert not list(tmp_path.rglob("*.db"))


def test_release_still_runs_full_checks_and_record_remains_explicit(verify, tmp_path):
    root = tmp_path / "source"
    (root / "scripts/check_rules.py").touch()
    (root / "desktop").mkdir()
    (root / "desktop/test.sh").write_text("exit 0\n")
    python = root / "backend/.venv/bin/python"
    python.parent.mkdir(parents=True)
    python.write_text("#!/bin/bash\nexit 0\n")
    python.chmod(0o700)
    release = verify("--release")
    assert release.returncode == 0
    for check in ("规矩检查", "测试系统自测", "固定案例", "后端测试", "前端单元测试", "做成应用再走一遍", "浏览器测试"):
        assert f"✓ {check}" in release.stdout
    record = verify("--record")
    assert record.returncode == 0 and "--suite full-offline --record" in record.stdout
