"""一条接一条往后写的测试记录。写下就落盘，中途被终止也看得到走到了哪一步。"""

import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Journal:
    def __init__(self, folder: Path):
        self.folder = folder
        folder.mkdir(parents=True, exist_ok=True)
        self.count = 0

    def write(self, file: str, **entry: Any) -> None:
        self.count += 1
        line = {"n": self.count, "at": now(), "mono": round(time.monotonic(), 4), **entry}
        with (self.folder / file).open("a", encoding="utf-8") as out:
            out.write(json.dumps(line, ensure_ascii=False, default=str) + "\n")

    def keep(self, name: str, content: Any) -> dict[str, Any]:
        """大块的证据单独存成文件，记录里只留位置、大小和指纹。"""
        path = self.folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        data = content if isinstance(content, bytes) else json.dumps(content, ensure_ascii=False, indent=1, default=str).encode()
        path.write_bytes(data)
        return {"path": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def read(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
