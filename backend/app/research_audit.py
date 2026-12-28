"""只在 Mac 接入目录留少量操作元数据。没有输入、结果正文、凭据、客户端名称或资料名称。"""
from contextlib import suppress
from datetime import datetime, timezone
import os
from pathlib import Path
import stat
import tempfile
import threading

from domain.mtl import canonical, digest

_LOCK = threading.Lock()
_CODES = {"invalid", "invalid_request", "busy", "conflict", "denied", "unavailable",
          "timeout", "unauthorized", "not_implemented", "expired"}


def _save(path, record):
    with _LOCK:
        previous = []
        with suppress(FileNotFoundError):
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                return
            if info.st_size < 128 * 1024:
                previous = path.read_bytes().splitlines()[-255:]
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
            try:
                f.write(b"\n".join([*previous, canonical(record).encode()]) + b"\n")
                f.close()
                os.replace(f.name, path)
            finally:
                with suppress(FileNotFoundError):
                    os.unlink(f.name)


def note(audit, status: str):
    if audit is None:
        return
    binding, name = audit
    event = {"time": datetime.now(timezone.utc).isoformat(timespec="seconds"), "operation": name,
             "connection": digest(["local-log", binding.id])[:16], "version": binding.version,
             "status": status if status in _CODES or status == "ok" else "unknown"}
    with suppress(OSError):
        _save(Path.home() / ".deepmind-query" / "research" / "activity.jsonl", event)
