import asyncio
import uuid
from functools import partial

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import create_async_engine

from app.deps import get_llm_client
from app.main import app
from domain.datetime_utils import utc_now
from domain.ports import LLMError
from infra.db import AsyncSessionLocal, DBGeneration, DBMessage, get_db, init_db
from infra.llm_client import FakeLLMClient
from infra.repositories import MessageRepository
from services.errors import ConflictError, NotFoundError
from web.errors import api_errors


@pytest.mark.parametrize("source, options, status, detail", [
    (ValueError("参数无效"), {}, 422, "参数无效"),
    (NotFoundError("不存在"), {}, 404, "不存在"),
    (NotFoundError("不存在"), {"legacy": True}, 400, "不存在"),
    (ConflictError("内容已变化"), {}, 409, "内容已变化"),
    (ConflictError("请重试", "stale"), {}, 409, {"code": "stale", "message": "请重试"}),
    (LLMError("offline", "无法连接"), {"model_errors": True}, 502, {"code": "offline", "message": "无法连接"}),
])
def test_api_errors_preserve_response(source, options, status, detail):
    with pytest.raises(HTTPException) as caught, api_errors(**options):
        raise source
    assert (caught.value.status_code, caught.value.detail) == (status, detail)


def test_api_errors_do_not_relabel_cancellation_or_unexpected_failures():
    for error in (asyncio.CancelledError(), HTTPException(401), SQLAlchemyError("internal"), LLMError("offline", "未连接")):
        with pytest.raises(type(error)) as caught, api_errors():
            raise error
        assert caught.value is error


@pytest_asyncio.fixture
async def api(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'api.db'}")
    await init_db(engine)
    sessions = partial(AsyncSessionLocal, bind=engine)

    async def override_db():
        async with sessions() as session:
            yield session

    async def override_llm():
        return FakeLLMClient(response="中文回答🌱", chunk_delay=0)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_llm_client] = override_llm
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client, sessions
    app.dependency_overrides.clear()
    await engine.dispose()


async def region_and_answer(client: httpx.AsyncClient, name="API"):
    region = (await client.post("/api/v1/regions", json={"name": name})).json()
    response = await client.post(
        f"/api/v1/nodes/{region['rootNodeId']}/messages?stream=v2",
        json={"content": "中文问题", "request_id": "api-request"},
    )
    assert response.status_code == 200
    assert "event: delta" in response.text
    assert "event: done" in response.text
    assert "中文回答🌱" in response.text
    messages = (await client.get(f"/api/v1/nodes/{region['rootNodeId']}/messages")).json()
    return region, messages


@pytest.mark.asyncio
async def test_http_dto_stream_legacy_and_deduplication(api):
    client, _ = api
    region, messages = await region_and_answer(client)
    assert [message["role"] for message in messages] == ["user", "assistant"]
    assert [message["seq"] for message in messages] == [1, 2]
    assert messages[1]["status"] == "completed"
    assert messages[1]["requestId"] == "api-request"

    replay = await client.post(
        f"/api/v1/nodes/{region['rootNodeId']}/messages?stream=v2",
        json={"content": "中文问题", "request_id": "api-request"},
    )
    assert replay.text.count("event: done") == 1
    assert len((await client.get(f"/api/v1/nodes/{region['rootNodeId']}/messages")).json()) == 2

    legacy = await client.post(
        f"/api/v1/nodes/{region['rootNodeId']}/messages",
        json={"content": "旧客户端"},
    )
    assert legacy.status_code == 200
    assert "data: 中文回答🌱" in legacy.text
    assert "data: [DONE]" in legacy.text
    assert "event: done" not in legacy.text


@pytest.mark.asyncio
async def test_http_anchor_error_codes_and_atomicity(api):
    client, sessions = api
    region, messages = await region_and_answer(client)
    root = region["rootNodeId"]
    other = (await client.post(f"/api/v1/nodes/{root}/children", json={"title": "other"})).json()
    other_answer_response = await client.post(
        f"/api/v1/nodes/{other['id']}/messages?stream=v2",
        json={"content": "other", "request_id": "other-request"},
    )
    assert other_answer_response.status_code == 200
    other_messages = (await client.get(f"/api/v1/nodes/{other['id']}/messages")).json()
    nodes_before = len((await client.get(f"/api/v1/regions/{region['id']}/nodes")).json())

    assert (await client.post("/api/v1/nodes/missing/children", json={"title": "x"})).status_code == 404
    assert (await client.post(
        f"/api/v1/nodes/{root}/children", json={"title": "x", "fork_message_id": "missing"},
    )).status_code == 404
    for message, expected in ((other_messages[1], 422), (messages[0], 422)):
        response = await client.post(
            f"/api/v1/nodes/{root}/children",
            json={"title": "invalid", "fork_message_id": message["id"]},
        )
        assert response.status_code == expected

    interrupted_id = str(uuid.uuid4())
    async with sessions() as session:
        session.add(DBMessage(
            id=interrupted_id, node_id=root, seq=99, role="assistant", content="partial",
            status="interrupted", request_id=None, created_at=utc_now(),
        ))
        await session.commit()
    response = await client.post(
        f"/api/v1/nodes/{root}/children",
        json={"title": "invalid", "fork_message_id": interrupted_id},
    )
    assert response.status_code == 409
    assert len((await client.get(f"/api/v1/regions/{region['id']}/nodes")).json()) == nodes_before


@pytest.mark.asyncio
async def test_http_generation_conflict_layout_validation_and_reconnect(api):
    client, sessions = api
    region, messages = await region_and_answer(client, "Conflict")
    root = region["rootNodeId"]
    async with sessions() as session:
        session.add(DBGeneration(node_id=root, request_id="active", created_at=utc_now()))
        await session.commit()
    conflict = await client.post(
        f"/api/v1/nodes/{root}/messages?stream=v2",
        json={"content": "second", "request_id": "second"},
    )
    assert conflict.status_code == 409
    reconnect = await client.get(f"/api/v1/nodes/{root}/requests/api-request")
    assert reconnect.status_code == 200
    assert len(reconnect.json()) == 2

    other = (await client.post("/api/v1/regions", json={"name": "Other"})).json()
    invalid_layout = await client.put(
        f"/api/v1/regions/{region['id']}/layout",
        json={"positions": [{"node_id": other["rootNodeId"], "x": 1, "y": 2}]},
    )
    assert invalid_layout.status_code == 422
    valid_layout = await client.put(
        f"/api/v1/regions/{region['id']}/layout",
        json={"positions": [{"node_id": root, "x": 10.5, "y": -20}]},
    )
    assert valid_layout.status_code == 200
    assert valid_layout.json()["positions"][0]["nodeId"] == root
    restored = await client.get(f"/api/v1/regions/{region['id']}/layout")
    assert restored.json()["positions"][0]["x"] == 10.5


@pytest.mark.asyncio
async def test_http_final_save_failure_emits_error_without_done(api, monkeypatch):
    client, _ = api
    region, _ = await region_and_answer(client, "Save failure")
    original = MessageRepository.update

    async def fail_completed(self, message):
        if message.role == "assistant" and message.status == "completed":
            raise SQLAlchemyError("injected final-frame failure")
        await original(self, message)

    monkeypatch.setattr(MessageRepository, "update", fail_completed)
    response = await client.post(
        f"/api/v1/nodes/{region['rootNodeId']}/messages?stream=v2",
        json={"content": "last frame", "request_id": "final-save-failure"},
    )
    assert response.status_code == 200
    assert "event: error" in response.text
    assert "persistence_failed" in response.text
    assert "event: done" not in response.text
    messages = await client.get(f"/api/v1/nodes/{region['rootNodeId']}/requests/final-save-failure")
    assert [message["role"] for message in messages.json()] == ["user", "assistant"]
    assert messages.json()[-1]["status"] == "interrupted"


@pytest.mark.asyncio
async def test_http_knowledge_keyword_search_contract(api):
    client, _ = api
    region, messages = await region_and_answer(client, "Knowledge search")
    root = region["rootNodeId"]
    extracted = await client.post(
        f"/api/v1/nodes/{root}/knowledge", json={"message_id": messages[1]["id"]}
    )
    assert extracted.status_code == 200

    matched = await client.get(f"/api/v1/nodes/{root}/knowledge", params={"query": "中文"})
    assert matched.status_code == 200
    assert len(matched.json()) == 1
    assert matched.json()[0]["score"] > 0
    assert "中文" in matched.json()[0]["matchedKeywords"]

    unmatched = await client.get(f"/api/v1/nodes/{root}/knowledge", params={"q": "量子引力"})
    assert unmatched.status_code == 200 and unmatched.json() == []
    invalid_limit = await client.get(f"/api/v1/nodes/{root}/knowledge", params={"query": "中文", "limit": 0})
    assert invalid_limit.status_code == 422
