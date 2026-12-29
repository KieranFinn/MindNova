"""只处理本机已结束的离线检查。默认预览，--apply 才会删除。"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

DAY = 86400
CHECK = re.compile(r"mindnova-check-[A-Za-z0-9]{6}")
RUN = re.compile(r"[0-9]{8}-[0-9]{6}-[a-f0-9]{4}")
WORK = re.compile(r"mindnova-dev-[a-z0-9_]{8}")
DONE = ".mindnova-finished.json"


def shape(path):
    info = path.lstat()
    return {"name": path.name, "device": info.st_dev, "inode": info.st_ino}


def managed_run(root, command):
    """只收尾本次分配的临时目录。子命令在原目录运行，保留正常的输入和输出位置。"""
    folder = Path(tempfile.mkdtemp(prefix="mindnova-dev-", dir=root))
    initial = shape(folder)
    env = dict(os.environ, MINDNOVA_WORK_DIR=str(folder), TMPDIR=str(folder))
    try:
        code = subprocess.run(command, env=env).returncode
    except BaseException:
        print("命令未正常退出，保留目录", folder, file=sys.stderr)
        raise
    if shape(folder) != initial or not owned(folder, stat.S_ISDIR):
        raise RuntimeError("本批目录被替换，已中止清理")
    with (folder / DONE).open("x") as marker:
        json.dump(dict(initial, result=code), marker)
    if code == 0 and eligible(folder, time.time()) and remove_idle(folder, time.time(), 0):
        return code
    print("本批临时目录暂留", folder, file=sys.stderr)
    return code


def owned(path, kind):
    info = path.lstat()
    return info.st_uid == os.getuid() and kind(info.st_mode)


def record(path):
    if not owned(path, stat.S_ISREG) or path.stat().st_size > 4_000_000:
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    return data if isinstance(data, dict) else {}


def retention(path):
    """只认完成凭证。演示、全程录制、未结束的临时会话不参与。"""
    if not owned(path, stat.S_ISDIR) or (path / ".keep").exists():
        return None
    if WORK.fullmatch(path.name):
        if not (path / DONE).is_file():
            return None
        marker = record(path / DONE)
        if type(marker.get("result")) is int and marker == dict(shape(path), result=marker["result"]):
            return 3 if marker["result"] else 0
    elif CHECK.fullmatch(path.name):
        marker = path / ".mindnova-failed"
        if marker.exists() and owned(marker, stat.S_ISREG) and marker.stat().st_size < 32:
            mode = marker.read_text().strip()
            if mode in ("feature", "diagnose") and {p.name for p in path.iterdir()} == {marker.name, "browser"}:
                return 3
            if mode == "daily" and all(RUN.fullmatch(p.name) or p.name in (marker.name, "pages")
                                       for p in path.iterdir()):
                return 3
        # 早期局部检查没有标记。仅接纳明确失败且只剩 Playwright 诊断的目录。
        if ({p.name for p in path.iterdir()} == {"browser"} and owned(path / "browser", stat.S_ISDIR)
                and record(path / "browser/.last-run.json").get("status") == "failed"):
            return 3
    elif path.parent.name == "mindnova-tests" and RUN.fullmatch(path.name):
        if (path / "status.json").exists() or (path / "timeline.jsonl").exists():
            return None  # 显式 --record 的命令实录，即便只跑了 smoke 也保留。
        report = record(path / "report.json")
        plan = report.get("plan")
        if (report.get("runId") == path.name and report.get("finishedAt") and isinstance(plan, dict)
                and plan.get("mode") == "fake" and plan.get("suite") in ("smoke", "regression")
                and report.get("cleanup") == {"status": "passed"}):
            return {"passed": 1, "failed": 3, "incomplete": 3}.get(report.get("overall"))
    return None


def old_tree(path, cutoff):
    """拒绝链接、挂载点、保留标记及最近仍有改动的目录。"""
    info = path.lstat()
    if (info.st_uid != os.getuid() or info.st_mtime >= cutoff
            or path.name in (".keep", ".git", ".deepmind-query", "deep_mind.db", "backups",
                             "outputs", "timeline.jsonl", ".gradle", ".env")
            or "android" in path.name.lower() or "安卓" in path.name
            or path.suffix.lower() in (".app", ".apk", ".aab", ".jks", ".keystore",
                                       ".gguf", ".mp4", ".mov", ".dmg")):
        return False
    if stat.S_ISREG(info.st_mode):
        return True
    return (stat.S_ISDIR(info.st_mode) and not path.is_mount()
            and all(old_tree(child, cutoff) for child in path.iterdir()))


def candidates(root):
    for child in root.iterdir():
        if CHECK.fullmatch(child.name) or WORK.fullmatch(child.name):
            yield child
        elif child.name == "mindnova-tests" and owned(child, stat.S_ISDIR):
            yield from (run for run in child.iterdir() if RUN.fullmatch(run.name))


def busy(path):
    # lsof 找不到占用时返回 1。读取受阻也不要冒险清理。
    result = subprocess.run(["/usr/sbin/lsof", "-nP", "-Fn", "+D", str(path)],
                            capture_output=True, timeout=15)
    return result.returncode != 1 or bool(result.stdout or result.stderr)


def eligible(path, cutoff):
    if WORK.fullmatch(path.name) and any(path.rglob("*.webm")):
        return False
    return old_tree(path, cutoff)


def remove_idle(path, cutoff, days):
    try:
        if busy(path) or retention(path) != days or not eligible(path, cutoff):
            return False
    except (OSError, subprocess.TimeoutExpired):
        return False
    if not shutil.rmtree.avoids_symlink_attacks:
        raise RuntimeError("当前 Python 不支持安全地移除目录")
    shutil.rmtree(path)
    return True


def sweep(root, apply=False):
    now = time.time()
    count = 0
    for path in candidates(root):
        try:
            days = retention(path)
            if days is None or not eligible(path, now - days * DAY):
                continue
            if apply and not remove_idle(path, now - days * DAY, days):
                continue
            count += 1
        except (FileNotFoundError, PermissionError, ValueError, TypeError, subprocess.TimeoutExpired, RecursionError):
            continue
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--apply", action="store_true")
    actions.add_argument("--run", nargs=argparse.REMAINDER, help="给一个开发命令分配独立临时目录并自动收尾")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("仅用于本机 Mac 检查目录")
    # 不信任调用者传入的 TMPDIR 或清理路径。
    location = subprocess.check_output(["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"], text=True).strip()
    if not location.startswith("/var/folders/") or not location.endswith("/T/"):
        parser.error("无法确认当前账户的系统临时目录")
    base = Path(location).resolve(strict=True)
    if not owned(base, stat.S_ISDIR):
        parser.error("临时目录归属不符")
    if args.run is not None:
        if not args.run:
            parser.error("--run 后需指定开发命令")
        sys.exit(managed_run(base, args.run))
    print("已清理" if args.apply else "可清理", sweep(base, args.apply), "个过期测试或开发目录")
