"""本机接入者的私有待办。身份、位置、正文分开，状态读取与线程定位不取正文。"""
from contextlib import contextmanager
import json
import os
import sqlite3
import stat
import time

from app import research
from domain.mtl import Invalid, canonical, decode, insist

_MAX_PENDING = 2 * 1024 * 1024
RETENTION = 7 * 24 * 60 * 60


def _directory(create):
    if not create and not research.ROOT.exists():
        return None
    research._private(research.ROOT, stat.S_ISDIR)
    directory = research.ROOT / "sync"
    if create:
        directory.mkdir(mode=0o700, exist_ok=True)
    if not directory.exists():
        return None
    research._private(directory, stat.S_ISDIR)
    return directory


class Store:
    def __init__(self, db):
        self.db = db

    def find(self, *, alias=None, source=None, binding=None):
        if not self.db:
            return None
        row = self.db.execute("SELECT metadata FROM bindings WHERE alias=? OR source=? OR id=?",
                              (alias, source, binding)).fetchone()
        return json.loads(row[0]) if row else None

    def all(self):
        if not self.db:
            return []
        return [json.loads(row[0]) for row in self.db.execute("SELECT metadata FROM bindings ORDER BY alias")]

    def erase(self, state):
        with self.db:
            self.db.execute("DELETE FROM pending WHERE id=?", (state["id"],))
            self.db.execute("DELETE FROM bindings WHERE id=?", (state["id"],))

    def document(self, state, turn):
        row = self.db.execute("SELECT body FROM pending WHERE id=? AND turn=?",
                              (state["id"], str(turn))).fetchone()
        return decode(row[0]) if row else None

    def save(self, state, turn=None, document=None):
        """磁盘上只有明确授权的未交付增量。状态与对应的清除/写入同时提交。"""
        sid = state["id"]
        with self.db:
            if document is not None and state["recovery"]:
                raw = canonical(document).encode()
                self.db.execute("INSERT OR REPLACE INTO pending VALUES (?,?,?)", (sid, str(turn), raw))
            saved = self.db.execute("SELECT turn FROM pending WHERE id=?", (sid,)).fetchall()
            for (n,) in saved:
                if not state["turns"].get(n, {}).get("body"):
                    self.db.execute("DELETE FROM pending WHERE id=? AND turn=?", (sid, n))
            amount = self.db.execute("SELECT coalesce(sum(length(body)),0) FROM pending WHERE id=?", (sid,)).fetchone()
            insist(amount[0] <= _MAX_PENDING, "待办", "请先处理积压的变化", "busy")
            self.db.execute("INSERT INTO bindings VALUES (?,?,?,?) "
                            "ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata",
                            (sid, state["alias"], state["source"], canonical(state)))


def _check_private(info):
    insist(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077
           and info.st_nlink == 1, "同步", "请核对本机私有待办的访问权限", "denied")


def _open_lock(path):
    fd = os.open(path, os.O_NOFOLLOW | os.O_RDWR | os.O_CREAT, 0o600)
    try:
        _check_private(os.fstat(fd))
        return fd
    except BaseException:
        os.close(fd)
        raise


def _lock(directory):
    # 串行化不同宿主进程；网络往返不持有 SQLite 事务，应用仍可读取已落盘的位置。
    import fcntl
    fd = _open_lock(directory / "write.lock")
    until = time.monotonic() + 3
    try:
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return fd
            except BlockingIOError:
                if time.monotonic() >= until:
                    raise Invalid("待办", "正在核对上一次写入，请稍后重试", "busy")
                time.sleep(0.025)
    except BaseException:
        os.close(fd)
        raise


@contextmanager
def database(*, write=False, create=False):
    directory = _directory(create)
    if directory is None or (not create and not (directory / "queue.db").exists()):
        yield Store(None)
        return
    lock, db = None, None
    try:
        if write:
            lock = _lock(directory)
        path = directory / "queue.db"
        # 不在 SQLite 外单独打开再关闭已有库，避免释放同进程其他连接的 POSIX 记录锁。
        if create and not path.exists():
            os.close(os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_CREAT | os.O_EXCL, 0o600))
        _check_private(path.lstat())
        db = sqlite3.connect(f"{path.as_uri()}?mode=rw", uri=True, timeout=2)
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA secure_delete=ON")
        if create:
            with db:
                db.execute("CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY,alias TEXT UNIQUE,"
                           "source TEXT UNIQUE, metadata TEXT NOT NULL)")
                db.execute("CREATE TABLE IF NOT EXISTS pending(id TEXT,turn TEXT,body BLOB NOT NULL,"
                           "PRIMARY KEY(id,turn))")
        if not write:
            db.execute("PRAGMA query_only=ON")
        yield Store(db)
    except (sqlite3.Error, json.JSONDecodeError):
        raise Invalid("待办", "无法核对本机待办，请检查应用与目录", "unavailable") from None
    finally:
        if db is not None:
            db.close()
        if lock is not None:
            os.close(lock)
