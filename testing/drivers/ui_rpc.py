"""和浏览器驱动说话的这一头。驱动是单独的进程，一行一个请求、一行一个回应。"""

import json
import os
import queue
import re
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

from testing.drivers.http_driver import Refused
from testing.runner.sandbox import ROOT, Blocked, Sandbox

DRIVER = ROOT / "testing" / "drivers" / "ui_driver.mjs"
# 容器里预装的浏览器；别处用 Playwright 自己的那一份
_CACHES = {"darwin": "Library/Caches/ms-playwright", "win32": "AppData/Local/ms-playwright"}
BROWSERS = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or str(Path.home() / _CACHES.get(sys.platform, ".cache/ms-playwright"))
CHROMIUM = os.environ.get("MINDNOVA_CHROMIUM") or ("/opt/pw-browsers/chromium" if Path("/opt/pw-browsers/chromium").exists() else "")


class UiError(RuntimeError):
    """界面上没有做成。可能是产品的问题，也可能是驱动找不到东西，看证据里的截图。"""


class Ui:
    def __init__(self, sandbox: Sandbox):
        self.log = sandbox.path("logs", "ui-driver.log").open("ab")
        try:
            self.process = subprocess.Popen(
                ["node", str(DRIVER)], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.log, text=True, encoding="utf-8",
                env={
                    **sandbox.environment(), "MINDNOVA_CHROMIUM": CHROMIUM, "PLAYWRIGHT_BROWSERS_PATH": BROWSERS,
                    "MINDNOVA_VIDEO": str(sandbox.path("evidence")) if os.environ.get("MINDNOVA_RECORD_DIR") else "",
                },
            )
        except FileNotFoundError as error:
            raise Blocked("没有装 Node，界面测不了") from error
        self.answers: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self.count = 0
        threading.Thread(target=self._listen, daemon=True).start()

    def _listen(self) -> None:
        assert self.process.stdout
        for line in self.process.stdout:
            self.answers.put(json.loads(line))
        self.answers.put(None)

    def send(self, method: str, seconds: float = 100, **params: Any) -> Any:
        self.count += 1
        assert self.process.stdin
        self.process.stdin.write(json.dumps({"id": self.count, "method": method, "params": params}, ensure_ascii=False) + "\n")
        self.process.stdin.flush()
        try:
            answer = self.answers.get(timeout=seconds)
        except queue.Empty:
            raise UiError(f"{method} 太久没有回应") from None
        if answer is None:
            raise UiError("浏览器驱动退出了")
        if refused := re.match(r"(?:Error: )?REFUSED (\d+) (.*)", answer.get("error", ""), re.DOTALL):
            raise Refused(int(refused[1]), refused[2])
        if not answer["ok"]:
            raise UiError(answer["error"])
        return answer["result"]

    def act(self, type_: str, target: str | None = None, window: str = "main", **data: Any) -> dict[str, Any]:
        return self.send("act", type=type_, target=target, input=data, window=window)

    def look(self, window: str = "main") -> dict[str, Any]:
        return self.send("look", window=window)

    def close(self) -> None:
        if self.process.poll() is None:
            try:
                self.send("close", seconds=10)
                self.process.wait(5)
            except (UiError, OSError, subprocess.TimeoutExpired):
                self.process.kill()
        self.log.close()
