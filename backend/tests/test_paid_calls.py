"""和钱有关的约定：按下停止就立刻断开模型，一次点击只调用一次。用本机上的假供应商验证，不联网。"""

import asyncio
import json

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker

from app.deps import get_llm_client
from app.main import app
from infra.db import get_db, init_db
from infra.llm_client import OpenAILLMClient
from tests.http_helpers import post_and_hang_up


class SlowProvider:
    """一直说个不停，或者一直沉默；记下有几次请求、对方什么时候断开。"""

    def __init__(self, talking: bool, status: int = 200):
        self.talking, self.status = talking, status
        self.requests = 0
        self.asked, self.disconnected = asyncio.Event(), asyncio.Event()

    async def __aenter__(self):
        self.server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        self.url = f"http://127.0.0.1:{self.server.sockets[0].getsockname()[1]}/v1"
        return self

    async def __aexit__(self, *_):
        self.server.close()

    async def _handle(self, reader, writer):
        head = (await reader.readuntil(b"\r\n\r\n")).decode().lower()
        await reader.readexactly(int(head.split("content-length: ")[1].split("\r\n")[0]))
        self.requests += 1
        self.asked.set()
        gone = asyncio.create_task(reader.read())
        if self.status != 200:
            writer.write(f"HTTP/1.1 {self.status} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode())
        else:
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n")
            choice = {"index": 0, "delta": {"content": "说" if self.talking else ""}}
            frame = {"id": "x", "object": "chat.completion.chunk", "created": 0, "model": "m", "choices": [choice]}
            while not gone.done():
                writer.write(f"data: {json.dumps(frame)}\n\n".encode())
                await asyncio.sleep(0.01)
            self.disconnected.set()
        writer.close()


@pytest_asyncio.fixture
async def root(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'paid.db'}")
    await init_db(engine)
    sessions = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def override_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        region = (await client.post("/api/v1/regions", json={"name": "计费"})).json()
        yield client, region["rootNodeId"]
    app.dependency_overrides.clear()
    await engine.dispose()


@pytest.mark.parametrize("talking", [True, False], ids=["说到一半", "还在思考"])
async def test_stop_disconnects_the_model_at_once(root, talking):
    client, node = root
    async with SlowProvider(talking) as provider:
        app.dependency_overrides[get_llm_client] = lambda: OpenAILLMClient("k", "m", provider.url)
        after = "event: delta" if talking else provider.asked
        await post_and_hang_up(f"/api/v1/nodes/{node}/messages?stream=v2", {"content": "问题"}, after)
        await asyncio.wait_for(provider.disconnected.wait(), timeout=1)
        assert provider.requests == 1
    roles = [item["role"] for item in (await client.get(f"/api/v1/nodes/{node}/messages")).json()]
    assert roles == (["user", "assistant"] if talking else ["user"])


async def test_a_failed_call_is_not_repeated_behind_your_back(root):
    client, node = root
    async with SlowProvider(talking=False, status=500) as provider:
        app.dependency_overrides[get_llm_client] = lambda: OpenAILLMClient("k", "m", provider.url)
        response = await client.post(f"/api/v1/nodes/{node}/messages?stream=v2", json={"content": "问题"})
    assert "llm_failed" in response.text
    assert provider.requests == 1
