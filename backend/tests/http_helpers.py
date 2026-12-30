import asyncio
import json

import httpx
from sqlalchemy import text

from app.main import app
from infra.db import DBKnowledgeCard, get_db, init_db


class LoopbackProvider:
    """端口只由系统分配一次。子类各自处理请求和应答。"""

    async def __aenter__(self):
        self.server = await asyncio.start_server(self.handle, "127.0.0.1", 0)
        self.url = f"http://127.0.0.1:{self.server.sockets[0].getsockname()[1]}/v1"
        return self

    async def __aexit__(self, *_):
        self.server.close()
        await self.server.wait_closed()


async def post_and_hang_up(path: str, body: dict, after: str | asyncio.Event, *, application=app) -> str:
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
    await asyncio.wait_for(application(scope, receive, send), timeout=5)
    return "".join(received)


async def ask(client: httpx.AsyncClient, node_id: str, content: str) -> dict:
    response = await client.post(f"/api/v1/nodes/{node_id}/messages?stream=v2", json={"content": content})
    assert "event: done" in response.text, response.text
    return (await client.get(f"/api/v1/nodes/{node_id}/messages")).json()[-1]


async def new_region(client: httpx.AsyncClient, name: str = "区域") -> dict:
    return (await client.post("/api/v1/regions", json={"name": name})).json()


async def legacy_card(region_id, node_id, answer_id, content="旧卡片留档"):
    """模拟旧版本写下的记录，仅在测试数据库中插入。"""
    from domain.datetime_utils import naive_utc, utc_now

    async for db in app.dependency_overrides[get_db]():
        db.add(DBKnowledgeCard(id="legacy-" + answer_id, region_id=region_id, node_id=node_id,
                              source_message_id=answer_id, content=content, normalized_content=content,
                              created_at=naive_utc(utc_now())))
        await db.commit()


async def run_sql(statement: str, **values) -> None:
    """只用测试注入的连接模拟旧版本写入。"""
    async for session in app.dependency_overrides[get_db]():
        await session.execute(text(statement), values)
        await session.commit()


async def restart() -> None:
    """用同一个测试库重走启动检查。"""
    async for session in app.dependency_overrides[get_db]():
        await init_db(session.bind)
