"""不走网络的引擎入口，给 Windows 和安卓的外壳用。

外壳和这里一行一条 JSON 地说话：Windows 走标准输入输出，安卓直接调用函数。没有端口，也不用套接字。

    进：{"id": 1, "method": "POST", "path": "/api/v1/…", "headers": {…}, "body": "…"}
        {"id": 1, "cancel": true}                 停下某个请求，等于断开连接
        {"id": 2, "task": "backup", "path": "…"}   备份到某个文件；"restore" 是从它恢复
    出：{"ready": true}
        {"id": 1, "status": 200, "headers": {…}}，{"id": 1, "text": "…"} 若干，{"id": 1, "end": true}
        {"id": 1, "error": "…"}
"""

import asyncio
import codecs
import json
import sys
import threading
from pathlib import Path
from typing import Callable
from urllib.parse import unquote

STOP_SECONDS = 2


class Bridge:
    def __init__(self, app, send: Callable[[str], None]):
        self._app = app
        self._send_line = send
        self._hangups: dict[int, asyncio.Event] = {}
        self._running: set[asyncio.Task] = set()

    async def serve(self, lines: "asyncio.Queue[str | None]") -> None:
        async with self._app.router.lifespan_context(self._app):
            self._say(ready=True)
            while (line := await lines.get()) is not None:
                self._receive(json.loads(line))
            await self._hang_up_all()

    def _say(self, **message: object) -> None:
        self._send_line(json.dumps(message, ensure_ascii=False))

    def _receive(self, message: dict) -> None:
        key = message["id"]
        if message.get("cancel"):
            if key in self._hangups:
                self._hangups[key].set()
            return
        if "task" in message:
            if message["task"] not in ("backup", "restore"):
                self._say(id=key, error="不支持的文件操作")
                return
            work = self._task(key, message["task"], Path(message["path"]))
        else:
            self._hangups[key] = asyncio.Event()
            work = self._request(key, message)
        task = asyncio.create_task(work)
        self._running.add(task)
        task.add_done_callback(self._running.discard)

    async def _hang_up_all(self) -> None:
        for hangup in self._hangups.values():
            hangup.set()
        if self._running:
            await asyncio.wait(self._running, timeout=STOP_SECONDS)

    async def _request(self, key: int, message: dict) -> None:
        path, _, query = message["path"].partition("?")
        body = [{"type": "http.request", "body": (message.get("body") or "").encode(), "more_body": False}]
        decoder = codecs.getincrementaldecoder("utf-8")("replace")

        async def receive() -> dict:
            if body:
                return body.pop()
            await self._hangups[key].wait()
            return {"type": "http.disconnect"}

        async def send(event: dict) -> None:
            if event["type"] == "http.response.start":
                headers = {name.decode(): value.decode("latin-1") for name, value in event["headers"]}
                self._say(id=key, status=event["status"], headers=headers)
            elif text := decoder.decode(event.get("body", b"")):
                self._say(id=key, text=text)

        headers = [(name.lower().encode(), value.encode()) for name, value in message.get("headers", {}).items()]
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "scheme": "http",
            "method": message["method"], "path": unquote(path), "raw_path": path.encode(),
            "query_string": query.encode(), "root_path": "", "headers": [(b"host", b"localhost"), *headers],
            "client": None, "server": ("localhost", None),
        }
        try:
            await self._app(scope, receive, send)
            self._say(id=key, end=True)
        except Exception as error:  # 一个请求出错不能带倒整个引擎；只报类型，不带内容
            print(f"request failed: {type(error).__name__}", file=sys.stderr, flush=True)
            self._say(id=key, error="程序内部出错，请重试")
        finally:
            del self._hangups[key]

    async def _task(self, key: int, name: str, path: Path) -> None:
        from app import backup
        from infra.db import engine, init_db

        try:
            if name == "backup":
                await asyncio.to_thread(backup.back_up, backup.database_file(), path)
            else:
                await asyncio.to_thread(backup.check, path)
                for hangup in self._hangups.values():
                    hangup.set()
                await engine.dispose()
                await asyncio.to_thread(backup.restore, backup.database_file(), path)
                await init_db()
            self._say(id=key, end=True)
        except SystemExit as error:  # backup 用它说明为什么不行
            self._say(id=key, error=str(error))
        except Exception as error:
            print(f"{name} failed: {type(error).__name__}", file=sys.stderr, flush=True)
            self._say(id=key, error="没有成功，请重试")


class Engine:
    """在自己的线程里跑；外壳从哪个线程调用都可以。"""

    def __init__(self, send: Callable[[str], None]):
        self._send = send
        self._loop = asyncio.new_event_loop()
        self._lines: asyncio.Queue[str | None] = asyncio.Queue()
        self._thread = threading.Thread(target=self._run, name="engine", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def receive(self, line: str | None) -> None:
        self._loop.call_soon_threadsafe(self._lines.put_nowait, line)

    def stop(self) -> None:
        # 初始化失败后循环可能已关闭，外壳仍可以正常退出。
        if self._thread.is_alive():
            try:
                self.receive(None)
            except RuntimeError:
                if not self._loop.is_closed():
                    raise
        self._thread.join(STOP_SECONDS + 2)

    def _run(self) -> None:
        asyncio.set_event_loop(self._loop)
        try:
            from app.main import app

            self._loop.run_until_complete(Bridge(app, self._send).serve(self._lines))
        except Exception as error:
            # 外壳不能让首屏一直等下去。日志中不含用户路径、数据库内容或口令。
            print(f"engine failed: {type(error).__name__}", file=sys.stderr, flush=True)
            self._send(json.dumps({"ready": False}))
        finally:
            rest = asyncio.all_tasks(self._loop)  # 推送库留下的守望任务，收拾干净再走
            for task in rest:
                task.cancel()
            self._loop.run_until_complete(asyncio.gather(*rest, return_exceptions=True))
            self._loop.close()


def main() -> None:
    """Windows：标准输入断开就说明窗口关了，跟着退出，不留后台程序。"""
    output = sys.stdout.buffer
    sys.stdout = sys.stderr  # 免得别处的 print 混进对话里
    if sys.platform == "win32":
        # 仅打开桌面应用的文件导入，不启用主机配对或本地套接字。
        from app.main import app

        app.state.research_files = True

    def send(line: str) -> None:
        output.write(line.encode() + b"\n")
        output.flush()

    engine = Engine(send)
    engine.start()
    for line in sys.stdin.buffer:
        if line.strip():
            engine.receive(line.decode())
    engine.stop()


if __name__ == "__main__":
    main()
