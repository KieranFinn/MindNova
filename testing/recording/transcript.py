"""命令行总记录跟报告同目录，子检查各自保留输出。重复查看不改动首次记录。"""
import json
import sys
import time
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime
from pathlib import Path

from testing.recording.library import SUITES, clean
from testing.runner.sandbox import inside


class Transcript:
    def __init__(self, arguments: list[str]):
        self.arguments = [clean(text) for text in arguments]
        self.at = datetime.now().astimezone().isoformat(timespec="milliseconds")
        self.started = time.monotonic()
        self.rows: list[tuple[float, str]] = []

    def write(self, text: str) -> int:
        self.rows.append((round(time.monotonic() - self.started, 4), clean(text)))
        return self.output.write(text)

    def flush(self) -> None:
        self.output.flush()

    def __getattr__(self, name):
        return getattr(self.output, name)

    def save(self, folder: Path, report: dict, code: int):
        status = inside(folder / "status.json", folder)
        if status.exists():
            return
        plan = report["plan"]
        suite = plan["suite"]
        title = SUITES.get(suite, suite)
        mode = "replay" if plan["mode"] == "replay" else "stress" if suite == "stress" else "local"
        meta = dict(name=suite, at=self.at, mode=mode, title=title, exit=code,
                    command=["python3", "scripts/test_system.py", *self.arguments],
                    seconds=round(time.monotonic() - self.started, 4))
        with inside(folder / "console.log", folder).open("x", encoding="utf-8") as output:
            output.writelines(text for _, text in self.rows)
        with inside(folder / "timeline.jsonl", folder).open("x", encoding="utf-8") as events:
            for row in self.rows:
                events.write(json.dumps(row, ensure_ascii=False) + "\n")
        with status.open("x", encoding="utf-8") as file:
            json.dump(meta, file, ensure_ascii=False, indent=1)


active: ContextVar[Transcript | None] = ContextVar("record_run", default=None)


@contextmanager
def transcript(arguments: list[str] | None, enabled: bool):
    record = Transcript(arguments if arguments is not None else sys.argv[1:]) if enabled else None
    token = active.set(record)
    try:
        if record:
            record.output = sys.stdout
            sys.stdout = record
        yield
    finally:
        if record:
            sys.stdout = record.output
        active.reset(token)
