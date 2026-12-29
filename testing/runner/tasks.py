"""项目里本来就有的检查，原样调用，不重写一遍。各跑各的，结果只看退出码和它自己报的数。"""

import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from testing.drivers.ui_rpc import CHROMIUM
from testing.recording.redact import clean
from testing.runner.sandbox import KEPT, PYTHON, ROOT, free_port
from testing.runner.journal import now


@dataclass(frozen=True)
class Task:
    title: str
    command: list[str]
    folder: str = "."
    counted: str = ""
    only: str = ""
    # 会到前台来试鼠标，或者很吃电脑，单独跑
    alone: bool = False
    timeout: float = 1200


TASKS = {
    "rules": Task("规矩检查", [sys.executable, "scripts/check_rules.py"], counted=r"(\d+) 条规矩，0 处违反"),
    "runner": Task("测试系统自测", [str(PYTHON), "-m", "pytest", "-v", "--tb=short", "-p", "no:cacheprovider", "-c", "backend/pytest.ini", "--rootdir", ".", "testing/tests"], counted=r"(\d+) passed"),
    "backend": Task("引擎测试", [str(PYTHON), "-m", "pytest", "-v", "--tb=short", "-p", "no:cacheprovider"], "backend", r"(\d+) passed"),
    "unit": Task("界面单元测试", ["npm", "run", "--silent", "test:unit"], "frontend", r"pass (\d+)"),
    "browser": Task("浏览器测试", ["npm", "run", "--silent", "test:e2e"], "frontend", r"(\d+) passed", alone=True),
    "native": Task("Mac 应用自测", ["bash", "desktop/test.sh"], ".", r"(应用检查全部通过)", only="darwin", alone=True),
}


def environment(name: str, record: Path) -> dict[str, str]:
    """只传编译器、浏览器和语言环境所需的设置。不同子套件不能共用数据库与录像目录。"""
    allowed = (*KEPT, "HOME", "USERPROFILE", "PLAYWRIGHT_BROWSERS_PATH", "CI", "DEVELOPER_DIR", "SDKROOT")
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    env.update(ENV_FILE="", PYTHONDONTWRITEBYTECODE="1", PYTHONUNBUFFERED="1", NO_COLOR="1",
               MINDNOVA_CHROMIUM=CHROMIUM, npm_config_audit="false", npm_config_fund="false")
    if os.environ.get("MINDNOVA_RECORD_DIR"):
        env["MINDNOVA_RECORD_DIR"] = str(record)
        if name == "browser":
            env["MINDNOVA_E2E_VIDEO"] = "on"
    if name == "runner":
        work = record / "independent"
        work.mkdir()
        env["TMPDIR"] = str(work)
    if name == "browser":
        page, engine = free_port(), free_port()
        while page == engine:
            engine = free_port()
        env.update(E2E_PAGE_PORT=str(page), E2E_ENGINE_PORT=str(engine))
    return env


def _stop(process: subprocess.Popen) -> None:
    # 每个命令在自己的会话中启动。超时也只停止这次检查启动的子进程。
    if process.poll() is None:
        try:
            if os.name == "posix":
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
        except ProcessLookupError:
            pass


def run_task(name: str, logs: Path) -> dict[str, Any]:
    task = TASKS[name]
    entry: dict[str, Any] = {"task": name, "title": task.title, "status": "unverified", "count": None}
    if task.only and sys.platform != task.only:
        return {**entry, "reason": f"只能在 {task.only} 上跑"}
    started = time.monotonic()
    log = logs / f"{name}.log"
    logs.mkdir(parents=True, exist_ok=True)
    record = logs / name
    record.mkdir(mode=0o700)
    meta = dict(name=name, title=task.title, at=now(), command=[clean(v) for v in task.command])
    metadata = record / "status.json"
    metadata.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    with log.open("w", encoding="utf-8") as out, (record / "timeline.jsonl").open("w", encoding="utf-8") as rows:
        def line(text: str):
            chunk = clean(text)
            print(chunk, file=out, end="", flush=True)
            print(json.dumps([round(time.monotonic() - started, 4), chunk], ensure_ascii=False), file=rows, flush=True)

        try:
            with subprocess.Popen(
                task.command, cwd=ROOT / task.folder, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL, env=environment(name, record), start_new_session=os.name == "posix",
            ) as process:
                assert process.stdout is not None
                deadline = threading.Event()

                def stop_at_limit():
                    deadline.set()
                    _stop(process)

                timer = threading.Timer(task.timeout, stop_at_limit)
                timer.daemon = True
                timer.start()
                try:
                    for raw in process.stdout:
                        line(raw.decode("utf-8", "replace"))
                    code = process.wait()
                    if deadline.is_set():
                        line(f"超过 {task.timeout:g} 秒上限，已停止这次检查。\n")
                        code = 124
                except BaseException:
                    _stop(process)
                    raise
                finally:
                    timer.cancel()
        except OSError as error:
            line(f"无法运行 {name} · {error}\n")
            code = 127
    text = log.read_text(encoding="utf-8", errors="replace")
    found = re.findall(task.counted, text)
    count = int(found[-1]) if found and found[-1].isdigit() else None
    if name == "native":
        count = len(re.findall(r"^✓ ", text, re.MULTILINE))
    # 测试名称、参数和错误栈也可能有“1 skipped”字样，只认三种工具自己的汇总行。
    endings = "\n".join(s for s in text.splitlines() if re.match(
        r"^\s*(?:=+\s+[0-9]+\s|[0-9]+ (?:passed|skipped|failed|did not run|flaky|xfailed|deselected)\b|[#ℹ]\s+(?:skipped|todo)\s)", s,
    ))
    skipped = re.search(r"\b[1-9]\d* (?:skipped|did not run|xfailed|deselected|flaky)\b|(?:skipped|todo) [1-9]\d*\b", endings)
    status = "passed" if code == 0 and found and count else "failed"
    if code == 0 and found and skipped:
        status = "unverified"
        entry["reason"] = f"有未验证的项目（{skipped.group()}）"
    if code == 0 and not (found and count):
        entry["reason"] = "未取得非零的通过数"
    meta.update(seconds=round(time.monotonic() - started, 4), exit=code, state=status, count=count)
    metadata.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    tail = text[-1500:] if status == "failed" else ""
    return {**entry, "status": status, "count": count, "ms": round(meta["seconds"] * 1000), "log": str(log), "tail": tail}
