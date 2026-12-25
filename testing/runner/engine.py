"""只给测试用的引擎启动器：同一份应用代码，外面多一圈观察和故障开关。

正式的应用包里没有这个文件，也没有任何接口能打开它。开关只在 /__test__/ 下面，要带这次启动时才有的口令。
"""

import argparse
import asyncio
import importlib
import os
import sys
import threading
import time
from typing import Any

from testing.runner.probe import Fault, Probe, count_requests, guard_network, observed, watch_writes

PREFIX = "/__test__/"


class Control:
    """在应用外面包一层：/__test__/ 开头的归测试用，做好的界面文件也从这里给，别的原样交给应用。"""

    def __init__(self, app: Any, probe: Probe, about: dict[str, Any], token: str, pages: Any = None):
        self.app = app
        self.probe = probe
        self.about = about
        self.token = token
        self.pages = pages

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http" or not scope["path"].startswith(PREFIX):
            ours = scope["type"] == "http" and self.pages and not scope["path"].startswith(("/api/", "/health"))
            await (self.pages if ours else self.app)(scope, receive, send)
            return
        from starlette.requests import Request
        from starlette.responses import JSONResponse

        request = Request(scope, receive)
        if not self.token or request.headers.get("x-test-token") != self.token:
            await JSONResponse({"error": "口令不对"}, 403)(scope, receive, send)
            return
        body = await request.json() if request.method == "POST" else {}
        try:
            result = await self.answer(request.method, scope["path"].removeprefix(PREFIX), dict(request.query_params), body)
            await JSONResponse(result)(scope, receive, send)
        except (KeyError, TypeError, ValueError) as error:
            await JSONResponse({"error": str(error)}, 422)(scope, receive, send)

    async def answer(self, method: str, name: str, query: dict[str, str], body: dict[str, Any]) -> Any:
        probe = self.probe
        if (method, name) == ("GET", "hello"):
            return self.about
        if (method, name) == ("GET", "seen"):
            since = int(query.get("since", 0))
            return {"calls": probe.calls[since:], "requests": probe.requests, "blocked": probe.blocked}
        if (method, name) == ("POST", "fault"):
            probe.arm(Fault(**body))
            return {"armed": len(probe.faults)}
        if (method, name) == ("GET", "faults"):
            return {"left": [fault.__dict__ for fault in probe.faults if fault.times]}
        if (method, name) == ("POST", "open"):
            probe.gate(body["name"]).opened.set()
            return {"opened": body["name"]}
        if (method, name) == ("GET", "reached"):
            try:
                await asyncio.wait_for(probe.gate(query["name"]).reached.wait(), float(query.get("wait", 5)))
            except asyncio.TimeoutError:
                return {"reached": False}
            return {"reached": True}
        raise ValueError(f"没有这个开关：{method} {name}")


def follow_parent(parent: int) -> None:
    """测试程序没了，引擎也跟着退出，不留在后台。"""
    def watch() -> None:
        while os.getppid() == parent:
            time.sleep(0.5)
        os._exit(0)

    threading.Thread(target=watch, daemon=True).start()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--run", required=True)
    parser.add_argument("--instance", required=True)
    parser.add_argument("--pages", default="", help="做好的界面放在哪。不给就只有接口")
    parser.add_argument("--load", action="append", default=[], help="模块:函数。给自测用，故意把应用弄坏，看查不查得出来")
    options = parser.parse_args()
    follow_parent(os.getppid())

    probe = Probe()
    guard_network(probe)  # 要赶在导入应用之前
    import uvicorn

    import app.deps as deps
    from app.config import settings
    from app.main import app

    deps.client_for = observed(deps.client_for, probe)
    count_requests(probe)
    watch_writes(probe)
    for name in options.load:
        module, function = name.split(":")
        getattr(importlib.import_module(module), function)(probe)
    about = {
        "run": options.run, "instance": options.instance, "pid": os.getpid(), "database": deps.get_database_path(),
        "settings": str(settings.model_settings_path), "provider": deps.get_settings_store().load().provider, "python": sys.version.split()[0],
    }
    from starlette.staticfiles import StaticFiles

    pages = StaticFiles(directory=options.pages, html=True) if options.pages else None
    uvicorn.run(Control(app, probe, about, os.environ.pop("TEST_TOKEN", ""), pages), host="127.0.0.1", port=options.port, loop="asyncio", log_level="warning")


if __name__ == "__main__":
    main()
