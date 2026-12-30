"""每次图解的耗时和结局，只留数字、阶段和校验原因，不留问答、图名或模型原文。"""
import json
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from time import perf_counter

import anyio

_MOST = 300
_PLAIN = re.compile(r"[一-鿿，。、·（）「」A-Za-z0-9_.：\[\] -]{1,110}")


def cause(error: Exception) -> str:
    """只留本机校验器自己写的说明。内部异常可能带着模型原文，只记类型。"""
    text = str(error)
    return text if isinstance(error, ValueError) and type(error).__module__ != "json.decoder" and _PLAIN.fullmatch(text) \
        and re.search(r"[一-鿿]", text) else type(error).__name__


@dataclass
class Note:
    started: float = field(default_factory=perf_counter)
    row: dict = field(default_factory=dict)

    def mark(self, name: str) -> None:
        self.row.setdefault(name, round(perf_counter() - self.started, 2))

    def add(self, **values: object) -> None:
        self.row.update(values)


class FigureLog:
    def __init__(self, path: Path | None):
        self.path = path

    @contextmanager
    def attempt(self, action: str, model: str) -> Iterator[Note]:
        note = Note(row={"at": datetime.now().astimezone().isoformat(timespec="seconds"), "action": action, "model": model})
        try:
            yield note
        except anyio.get_cancelled_exc_class():
            note.add(outcome="cancelled")
            raise
        except Exception as error:
            note.add(outcome="failed")
            note.row.setdefault("reason", getattr(error, "code", None) or cause(error))
            raise
        finally:
            note.mark("total")
            self._write(note.row)

    def _write(self, row: dict) -> None:
        if not self.path:
            return
        try:
            lines = self.path.read_text(encoding="utf-8").splitlines() if self.path.exists() else []
            lines = [*lines[1 - _MOST:], json.dumps(row, ensure_ascii=False)]
            self.path.touch(mode=0o600, exist_ok=True)
            self.path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        except (OSError, ValueError):
            pass  # 记不下来不能影响图解本身
