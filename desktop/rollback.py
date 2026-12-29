"""本机开发安装的回退副本。只有核验并确认安装成功的这一类副本参与轮换。"""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import sqlite3
import stat
import subprocess
import tempfile
import time
import zipfile
from contextlib import closing, contextmanager

MARK = ".mindnova-install-v1.json"
MANAGED = re.compile(r"(?:开发安装前|分支和练习更新前)-\d+(?:\.\d+){1,3}-\d{8}-\d{6}-[a-z0-9_]{8}")
ARCHIVE = re.compile(r"MindNova-(\d+(?:\.\d+){1,3})\.app\.zip")
SNAP = "安装前快照.db"


def owned(path, kind):
    info = path.lstat()
    return info.st_uid == os.getuid() and kind(info.st_mode)


def private_root():
    root = Path.home() / ".deepmind-query" / "backups"
    if root.resolve() != root:
        raise ValueError("备份路径含符号链接")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not owned(root, stat.S_ISDIR) or root.stat().st_mode & 0o022:
        raise ValueError("备份目录不受当前用户独占管理")
    return root


def version(app):
    if app.is_symlink() or not app.is_dir():
        raise ValueError("应用路径异常")
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    value = info["CFBundleShortVersionString"]
    if info["CFBundleIdentifier"] != "local.deepmind-query" or not ARCHIVE.fullmatch(f"MindNova-{value}.app.zip"):
        raise ValueError("应用身份或版本不符")
    subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", app], check=True, timeout=90)
    return value


def contents(folder):
    if not owned(folder, stat.S_ISDIR) or not MANAGED.fullmatch(folder.name) or folder.resolve() != folder:
        raise ValueError("非本机安装备份")
    names = {f.name for f in folder.iterdir()}
    packages = [n for n in names if ARCHIVE.fullmatch(n)]
    if len(packages) != 1 or names - {MARK, SNAP} != set(packages) or SNAP not in names:
        raise ValueError("备份不完整或含额外内容")
    if not all(owned(folder / name, stat.S_ISREG) for name in names):
        raise ValueError("备份归属或文件类型不符")
    package = folder / packages[0]
    if not folder.name.split("-", 1)[1].startswith(ARCHIVE.fullmatch(package.name)[1] + "-"):
        raise ValueError("备份版本与目录不符")
    return package, folder / SNAP


def fingerprints(files):
    result = {}
    for path in files:
        h = hashlib.sha256()
        with path.open("rb") as src:
            for chunk in iter(lambda: src.read(1024 * 1024), b""):
                h.update(chunk)
        result[path.name] = h.hexdigest()
    return result


def verify(folder):
    package, db = contents(folder)
    with closing(sqlite3.connect(db.as_uri() + "?immutable=1&mode=ro", uri=True)) as con:
        con.execute("PRAGMA trusted_schema=OFF")
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {"nodes", "regions", "messages"} <= tables or con.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("对话备份损坏")
    with zipfile.ZipFile(package) as arc:
        for item in arc.infolist():
            if not item.filename.startswith("MindNova.app/") or ".." in Path(item.filename).parts or stat.S_ISLNK(item.external_attr >> 16):
                raise ValueError("安装备份中有意外路径")
        if arc.testzip() is not None:
            raise ValueError("安装备份校验失败")
    with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".verify-") as temp:
        subprocess.run(["/usr/bin/ditto", "-x", "-k", package, temp], check=True, timeout=90)
        if version(Path(temp) / "MindNova.app") != ARCHIVE.fullmatch(package.name)[1]:
            raise ValueError("安装备份版本不符")
    return fingerprints((package, db))


def in_use(folder):
    check = subprocess.run(["/usr/sbin/lsof", "-nP", "-Fn", "+D", folder],
                           capture_output=True, timeout=15)
    return check.returncode != 1 or bool(check.stdout or check.stderr)


def receipt(folder):
    files = contents(folder)
    marker = folder / MARK
    if not marker.is_file() or marker.stat().st_size > 1024:
        raise ValueError("无成功凭证")
    data = json.loads(marker.read_bytes())
    if not isinstance(data, dict) or type(data.get("when")) is not int or data.get("files") != fingerprints(files):
        raise ValueError("备份内容有变化")
    return data["when"]


def rotate(root, latest):
    """只删凭证更早、文件逐一匹配且未占用的旧副本。未知内容和 .keep 会使 contents 拒绝。"""
    if latest.parent != root or not shutil.rmtree.avoids_symlink_attacks:
        raise ValueError("备份清理范围异常")
    when = receipt(latest)
    count = 0
    for old in root.iterdir():
        if old == latest or not MANAGED.fullmatch(old.name):
            continue
        try:
            if receipt(old) < when and not in_use(old) and receipt(old) < when and receipt(latest) == when:
                shutil.rmtree(old)
                count += 1
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            print(f"保留 {old.name}，{error}")
    return count


def confirm(folder, installed, checked=None):
    root = private_root()
    if folder.parent != root:
        raise ValueError("备份位置不符")
    version(installed)
    hashes = verify(folder) if checked is None else checked
    if fingerprints(contents(folder)) != hashes:
        raise ValueError("安装期间备份已变化，保留原有副本")
    with (folder / MARK).open("x") as stamp:
        json.dump({"when": time.time_ns(), "files": hashes}, stamp)
        stamp.flush()
        os.fsync(stamp.fileno())
    rotate(root, folder)


@contextmanager
def preparing(app):
    """由安装器在旧版退出后调用。备份创建或安装失败时保留上一份成功副本。"""
    source = Path.home() / ".deepmind-query" / "deep_mind.db"
    if not app.exists() or not source.exists():
        yield None
        return
    root = private_root()
    if not owned(source, stat.S_ISREG):
        raise ValueError("本机数据库位置或归属异常")
    old = version(app)
    before = app.lstat()
    stamp = time.strftime("%Y%m%d-%H%M%S")
    folder = Path(tempfile.mkdtemp(prefix=f"开发安装前-{old}-{stamp}-", dir=root))
    package = folder / f"MindNova-{old}.app.zip"
    try:
        subprocess.run(["/usr/bin/ditto", "-c", "-k", "--keepParent", app, package], check=True, timeout=120)
        package.chmod(0o600)
        env = dict(HOME=str(Path.home()), ENV_FILE="", DATABASE_URL=f"sqlite+aiosqlite:///{source}")
        subprocess.run([app / "Contents/Helpers/deepmind-engine", "app.backup", "--to", folder / SNAP],
                       check=True, env=env, timeout=90)
        checked = verify(folder)
    except BaseException:
        # 到这里旧应用还没被替换，仅移除本次未完成的临时产物。
        shutil.rmtree(folder, ignore_errors=True)
        raise
    try:
        yield folder
    except BaseException:
        # 换回原应用后，清除本次重复副本。若原包回退失败则保留应急副本。
        if app.exists() and os.path.samestat(before, app.lstat()):
            try:
                if not in_use(folder) and fingerprints(contents(folder)) == checked:
                    shutil.rmtree(folder)
            except (OSError, ValueError, subprocess.TimeoutExpired):
                pass
        raise
    confirm(folder, app, checked)


def retry_rotation(root):
    """仅补做因占用而推迟的轮换。最新凭证失效时整批保留。"""
    if not root.exists():
        return 0
    if root.resolve() != root or not owned(root, stat.S_ISDIR) or root.stat().st_mode & 0o022:
        raise ValueError("备份位置异常")
    marked = [p for p in root.iterdir() if MANAGED.fullmatch(p.name)
              and owned(p, stat.S_ISDIR) and not (p / ".keep").exists() and (p / MARK).is_file()]
    if len(marked) < 2:
        return 0
    latest = max(marked, key=receipt)
    verify(latest)
    return rotate(root, latest)


if __name__ == "__main__":
    import argparse
    import sys

    parser = argparse.ArgumentParser(description="只重试本机开发安装完成后尚未轮换的受管备份")
    parser.add_argument("--prune", required=True, action="store_true")
    parser.parse_args()
    if sys.platform != "darwin":
        parser.error("仅适用于本机 Mac")
    print("已清理", retry_rotation(Path.home() / ".deepmind-query/backups"), "份过期安装备份")
