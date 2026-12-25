"""项目里本来就有的检查，原样调用，不重写一遍。各跑各的，结果只看退出码和它自己报的数。"""

import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from testing.drivers.ui_rpc import CHROMIUM
from testing.runner.sandbox import PYTHON, ROOT


@dataclass(frozen=True)
class Task:
    title: str
    command: list[str]
    folder: str = "."
    counted: str = ""
    only: str = ""
    # 会到前台来试鼠标，或者很吃电脑，单独跑
    alone: bool = False


TASKS = {
    "rules": Task("规矩检查", [sys.executable, "scripts/check_rules.py"], counted=r"(\d+) 条规矩，0 处违反"),
    "runner": Task("测试系统自测", [str(PYTHON), "-m", "pytest", "-q", "-p", "no:cacheprovider", "-c", "backend/pytest.ini", "--rootdir", ".", "testing/tests"], counted=r"(\d+) passed"),
    "backend": Task("引擎测试", [str(PYTHON), "-m", "pytest", "-q", "-p", "no:cacheprovider"], "backend", r"(\d+) passed"),
    "unit": Task("界面单元测试", ["npm", "run", "--silent", "test:unit"], "frontend", r"pass (\d+)"),
    "browser": Task("浏览器测试", ["npm", "run", "--silent", "test:e2e"], "frontend", r"(\d+) passed", alone=True),
    "native": Task("Mac 应用自测", ["bash", "desktop/test.sh"], ".", r"(应用检查全部通过)", only="darwin", alone=True),
}


def run_task(name: str, logs: Path) -> dict[str, Any]:
    task = TASKS[name]
    entry: dict[str, Any] = {"task": name, "title": task.title, "status": "unverified", "count": None}
    if task.only and sys.platform != task.only:
        return {**entry, "reason": f"只能在 {task.only} 上跑"}
    started = time.monotonic()
    log = logs / f"{name}.log"
    logs.mkdir(parents=True, exist_ok=True)
    with log.open("wb") as out:
        code = subprocess.run(
            task.command, cwd=ROOT / task.folder, stdout=out, stderr=subprocess.STDOUT, env={**os.environ, "MINDNOVA_CHROMIUM": CHROMIUM},
        ).returncode
    text = log.read_text(encoding="utf-8", errors="replace")
    found = re.findall(task.counted, text)
    count = int(found[-1]) if found and found[-1].isdigit() else None
    status = "passed" if code == 0 and found else "failed"
    tail = "" if status == "passed" else text[-1500:]
    return {**entry, "status": status, "count": count, "ms": round((time.monotonic() - started) * 1000), "log": str(log), "tail": tail}
