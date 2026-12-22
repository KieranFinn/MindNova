import asyncio
import json

from app.main import app


async def post_and_hang_up(path: str, body: dict, after: str | asyncio.Event) -> str:
    """像真实浏览器那样中途断开：直接走 ASGI 协议，收到 after 这段文字、或 after 事件发生后，报告连接已断。"""
    hung_up = after if isinstance(after, asyncio.Event) else asyncio.Event()
    received: list[str] = []
    requests = iter([{"type": "http.request", "body": json.dumps(body).encode(), "more_body": False}])

    async def receive():
        message = next(requests, None)
        if message:
            return message
        await hung_up.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        received.append(message.get("body", b"").decode())
        if isinstance(after, str) and after in "".join(received):
            hung_up.set()

    path, _, query = path.partition("?")
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "scheme": "http",
        "path": path, "raw_path": path.encode(), "query_string": query.encode(), "root_path": "",
        "headers": [(b"host", b"test"), (b"content-type", b"application/json")],
        "client": ("127.0.0.1", 1), "server": ("test", 80),
    }
    await asyncio.wait_for(app(scope, receive, send), timeout=5)
    return "".join(received)
