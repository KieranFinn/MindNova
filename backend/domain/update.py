"""新版应用的信息，以及怎样算“更新”。"""

import re
from dataclasses import dataclass
from typing import Literal

UpdateStage = Literal["none", "available", "downloading", "ready"]


class UpdateError(ValueError):
    """检查或下载没成功。文字直接给人看。"""


@dataclass(frozen=True)
class Release:
    version: str
    notes: str
    url: str
    size: int
    sha256: str


@dataclass(frozen=True)
class UpdateStatus:
    supported: bool
    current: str
    stage: UpdateStage = "none"
    latest: str | None = None
    notes: str = ""
    progress: int = 0
    message: str | None = None


def is_newer(candidate: str, current: str) -> bool:
    """按数字比，1.10 比 1.9 新。看不懂的版本号一律不当成新版。"""
    return _numbers(candidate) > _numbers(current) > ()


def _numbers(version: str) -> tuple[int, ...]:
    if not re.fullmatch(r"\d+(\.\d+)*", version):
        return ()
    parts = [int(part) for part in version.split(".")]
    while len(parts) > 1 and parts[-1] == 0:
        parts.pop()  # 1.0 和 1 是同一版
    return tuple(parts)
