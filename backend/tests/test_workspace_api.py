"""新增接口的 HTTP 契约：小票、活动时间、密度、导出、设置、访问来源限制。"""

import asyncio

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker

from app.deps import get_database_path, get_llm_client, get_settings_store
from app.main import app
from domain.model_settings import ModelSettings
from infra.db import get_db, init_db
from infra.llm_client import FakeLLMClient, UnconfiguredLLMClient
from infra.settings_store import FileModelSettingsStore
from services.region_service import RegionService
from tests.http_helpers import post_and_hang_up

SECRET = "test-secret-value"


@pytest_asyncio.fixture
async def client(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'api.db'}")
    await init_db(engine)
    sessions = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def override_db():
        async with sessions() as session:
            yield session

    store = FileModelSettingsStore(
        tmp_path / "model.json", ModelSettings("fake", "deepseek-chat", "https://api.deepseek.com/v1")
    )
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0)
    app.dependency_overrides[get_settings_store] = lambda: store
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        yield http
    app.dependency_overrides.clear()
    await engine.dispose()


async def ask(client: httpx.AsyncClient, node_id: str, content: str) -> dict:
    response = await client.post(f"/api/v1/nodes/{node_id}/messages?stream=v2", json={"content": content})
    assert "event: done" in response.text, response.text
    return (await client.get(f"/api/v1/nodes/{node_id}/messages")).json()[-1]


async def new_region(client: httpx.AsyncClient, name: str = "区域") -> dict:
    return (await client.post("/api/v1/regions", json={"name": name})).json()


async def test_every_answer_keeps_a_receipt_of_what_the_model_saw(client):
    region = await new_region(client)
    root = region["rootNodeId"]
    first = await ask(client, root, "第一问")
    assert first["context"] == {"ownMessages": 0, "inheritedMessages": 0, "summarizedNodes": [], "knowledgeIds": []}
    child = (await client.post(f"/api/v1/nodes/{root}/children", json={"title": "分支", "fork_message_id": first["id"]})).json()
    await ask(client, root, "第二问")
    answer = await ask(client, child["id"], "分支里的问题")
    assert answer["context"]["ownMessages"] == 0
    assert answer["context"]["inheritedMessages"] == 2, "只看得到分叉前那一轮，看不到根节点的第二问"

    messages = (await client.get(f"/api/v1/nodes/{child['id']}/messages")).json()
    assert messages[0]["context"] is None


async def test_nodes_report_density_and_activity(client):
    region = await new_region(client)
    root = region["rootNodeId"]
    before = (await client.get("/api/v1/regions")).json()["regions"][0]["lastActiveAt"]
    assert before is not None, "RegionCreated 事件要有人处理"
    answer = await ask(client, root, "一个问题")
    await client.post(f"/api/v1/nodes/{root}/knowledge", json={"message_id": answer["id"]})
    await client.post(f"/api/v1/nodes/{root}/children", json={"title": "空分支"})

    nodes = (await client.get(f"/api/v1/regions/{region['id']}/nodes")).json()
    assert [(node["rounds"], node["knowledgeCount"]) for node in nodes] == [(1, 1), (0, 0)]
    after = (await client.get(f"/api/v1/regions/{region['id']}")).json()["lastActiveAt"]
    assert after > before and nodes[0]["lastActiveAt"] == after
    assert after.endswith("Z"), "时间要带时区，否则浏览器会差出几个小时"


async def test_second_root_is_refused_over_http(client):
    region = await new_region(client)
    refused = await client.post(f"/api/v1/regions/{region['id']}/nodes", json={"title": "又一个根"})
    assert refused.status_code == 400 and "根节点" in refused.json()["detail"]
    child = await client.post(
        f"/api/v1/regions/{region['id']}/nodes", json={"title": "子节点", "parent_id": region["rootNodeId"]}
    )
    assert child.status_code == 200 and child.json()["depth"] == 1


async def test_tidying_the_map_forgets_manual_positions_only(client):
    region = await new_region(client)
    root = region["rootNodeId"]
    url = f"/api/v1/regions/{region['id']}/layout"
    await client.put(url, json={"positions": [{"nodeId": root, "x": 12, "y": 34}]})
    assert (await client.get(url)).json()["positions"] == [{"nodeId": root, "x": 12, "y": 34}]
    assert (await client.delete(url)).json() == {"positions": []}
    assert (await client.get(url)).json() == {"positions": []}
    assert len((await client.get(f"/api/v1/regions/{region['id']}/nodes")).json()) == 1
    assert (await client.delete("/api/v1/regions/missing/layout")).status_code == 404


async def test_report_answers_where_each_source_is(client):
    region = await new_region(client)
    root = region["rootNodeId"]
    url = f"/api/v1/regions/{region['id']}/analysis/bigbang"
    for question in ("一", "二"):
        await ask(client, root, question)
    assert "聊满 3 轮" in (await client.post(url)).text
    answer = await ask(client, root, "三")
    stream = await client.post(url)
    assert "event: report" in stream.text
    report = (await client.get(f"/api/v1/regions/{region['id']}/analysis/bigbang")).json()
    assert report["content"]["next_steps"][0]["source_ids"] == [answer["id"]]
    assert report["content"]["stats"]["rounds"] == 3
    assert sorted((item["nodeTitle"], item["seq"]) for item in report["sources"]) == [("区域", seq) for seq in range(1, 7)]
    assert report["newRounds"] == 0
    await ask(client, root, "报告之后的问题")
    assert (await client.get(f"/api/v1/regions/{region['id']}/analysis/bigbang")).json()["newRounds"] == 1


async def test_region_exports_as_plain_markdown(client):
    region = await new_region(client, "光合作用 / 笔记")
    root = region["rootNodeId"]
    answer = await ask(client, root, "叶绿体是什么")
    await client.post(f"/api/v1/nodes/{root}/knowledge", json={"message_id": answer["id"]})
    child = (await client.post(f"/api/v1/nodes/{root}/children", json={"title": "分支", "fork_message_id": answer["id"]})).json()
    await ask(client, child["id"], "继续问")
    await ask(client, child["id"], "再问")
    await client.post(f"/api/v1/regions/{region['id']}/analysis/bigbang")

    response = await client.get(f"/api/v1/regions/{region['id']}/export")
    assert response.headers["content-type"].startswith("text/markdown")
    assert "%E5%85%89%E5%90%88%E4%BD%9C%E7%94%A8%20%2F%20" in response.headers["content-disposition"]
    text = response.text
    assert text.startswith("# 光合作用 / 笔记\n")
    assert "- 光合作用 / 笔记（1 轮）\n  - 分支（2 轮）" in text
    assert "*从「光合作用 / 笔记」第 2 条回答分叉*" in text
    assert text.index("叶绿体是什么") < text.index("继续问") < text.index("## BigBang 报告")
    assert "- 关键知识：" in text
    assert (await client.get("/api/v1/regions/missing/export")).status_code == 404


async def test_model_settings_never_return_the_key(client):
    saved = await client.put(
        "/api/v1/settings/model",
        json={"provider": "openai", "model": "deepseek-chat", "baseUrl": "https://api.deepseek.com/v1", "apiKey": SECRET},
    )
    assert saved.status_code == 200
    loaded = await client.get("/api/v1/settings/model")
    assert loaded.json() == {
        "provider": "openai", "model": "deepseek-chat", "baseUrl": "https://api.deepseek.com/v1",
        "keyOrigins": ["https://api.deepseek.com"], "locked": False,
    }
    assert SECRET not in saved.text + loaded.text
    assert (await client.get("/health")).json()["llm_provider"] == "openai"
    refused = await client.put(
        "/api/v1/settings/model",
        json={"provider": "openai", "model": "m", "baseUrl": "https://elsewhere.example/v1"},
    )
    assert refused.status_code == 422 and "密钥" in refused.json()["detail"]


async def test_without_a_key_old_conversations_stay_readable(client):
    region = await new_region(client)
    root = region["rootNodeId"]
    answer = await ask(client, root, "以前的问题")
    app.dependency_overrides[get_llm_client] = UnconfiguredLLMClient

    assert len((await client.get(f"/api/v1/nodes/{root}/messages")).json()) == 2
    stream = await client.post(f"/api/v1/nodes/{root}/messages?stream=v2", json={"content": "新问题"})
    assert "llm_not_configured" in stream.text and "设置" in stream.text
    follow_ups = await client.post(f"/api/v1/nodes/{root}/follow-ups", json={"message_id": answer["id"]})
    assert follow_ups.status_code == 502
    assert follow_ups.json()["detail"]["code"] == "llm_not_configured"


async def test_too_long_question_is_refused_before_anything_is_saved(client, monkeypatch):
    region = await new_region(client)
    root = region["rootNodeId"]
    monkeypatch.setattr("app.deps.settings.max_context_tokens", 100)
    refused = await client.post(f"/api/v1/nodes/{root}/messages?stream=v2", json={"content": "长" * 200})
    assert refused.status_code == 422 and "太长" in refused.json()["detail"]
    assert (await client.get(f"/api/v1/nodes/{root}/messages")).json() == []


async def test_only_local_addresses_are_served(client):
    """把恶意域名解析到 127.0.0.1 的网页，浏览器带来的 Host 是它自己的域名。"""
    blocked = await client.get("/api/v1/regions", headers={"Host": "evil.example"})
    assert blocked.status_code == 400


class PausingLLM:
    """说了一句就停住，像真实模型想很久的时候。"""

    async def chat_stream(self, messages, json_output=False):
        yield "半截回答"
        await asyncio.sleep(30)


class EndlessLLM:
    """一直说个不停，只有断开才会停。"""

    async def chat_stream(self, messages, json_output=False):
        while True:
            yield "半截回答"
            await asyncio.sleep(0)


class SteadyLLM:
    """一直说，但像真的模型那样每段之间有间隔。不留间隔的话，两秒能说四万段，别的请求全被挤到后面。"""

    async def chat_stream(self, messages, json_output=False):
        while True:
            yield "半截回答"
            await asyncio.sleep(0.01)


@pytest.mark.parametrize("model", [PausingLLM, EndlessLLM])
async def test_stopping_midway_keeps_the_partial_answer_and_frees_the_node(client, model):
    """按下停止就是断开连接。半截回答要存下来，节点要能马上继续用，不能一直卡在“正在生成”。"""
    region = await new_region(client)
    root = region["rootNodeId"]
    url = f"/api/v1/nodes/{root}/messages?stream=v2"
    app.dependency_overrides[get_llm_client] = model
    body = {"content": "问题", "request_id": "stopped"}
    stream = await post_and_hang_up(url, body, after="event: delta")
    assert "event: done" not in stream

    question, answer = (await client.get(f"/api/v1/nodes/{root}/messages")).json()
    assert answer["status"] == "interrupted" and answer["content"].startswith("半截回答")
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0)
    retried = await client.post(url, json=body)
    assert "event: done" in retried.text
    messages = (await client.get(f"/api/v1/nodes/{root}/messages")).json()
    assert [(item["role"], item["status"]) for item in messages] == [("user", "completed"), ("assistant", "completed")]


async def test_stopping_before_the_first_word_leaves_no_empty_answer(client):
    class ThinkingLLM:
        async def chat_stream(self, messages, json_output=False):
            await asyncio.sleep(30)
            yield "太晚了"

    region = await new_region(client)
    root = region["rootNodeId"]
    app.dependency_overrides[get_llm_client] = ThinkingLLM
    task = asyncio.create_task(post_and_hang_up(f"/api/v1/nodes/{root}/messages?stream=v2", {"content": "问题"}, after="never"))
    while len((await client.get(f"/api/v1/nodes/{root}/messages")).json()) < 2:
        await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    messages = (await client.get(f"/api/v1/nodes/{root}/messages")).json()
    assert [item["role"] for item in messages] == ["user"]


async def test_settings_tell_the_user_where_conversations_are_stored(client):
    app.dependency_overrides[get_database_path] = lambda: "/somewhere/deep_mind.db"
    assert (await client.get("/api/v1/settings/storage")).json() == {"database": "/somewhere/deep_mind.db"}


async def test_deleting_a_branch_while_it_is_answering_leaves_nothing_behind(client):
    region = await new_region(client)
    answer = await ask(client, region["rootNodeId"], "第一问")
    child = (await client.post(
        f"/api/v1/nodes/{region['rootNodeId']}/children", json={"title": "分支", "fork_message_id": answer["id"]}
    )).json()
    app.dependency_overrides[get_llm_client] = SteadyLLM
    stop = asyncio.Event()
    stream = asyncio.create_task(post_and_hang_up(f"/api/v1/nodes/{child['id']}/messages?stream=v2", {"content": "问题"}, stop))
    while len((await client.get(f"/api/v1/nodes/{child['id']}/messages")).json()) < 2:
        await asyncio.sleep(0.01)
    assert (await client.delete(f"/api/v1/nodes/{child['id']}")).status_code == 200
    stop.set()
    await stream

    async for session in app.dependency_overrides[get_db]():
        for table in ("messages", "generations", "node_summaries"):
            left = await session.execute(text(f"SELECT COUNT(*) FROM {table} WHERE node_id = :id"), {"id": child["id"]})
            assert left.scalar() == 0, table
    assert (await ask_offline(client, region["rootNodeId"]))["status"] == "completed"


async def ask_offline(client, node_id):
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0)
    return await ask(client, node_id, "删除之后继续问")


async def test_listing_nodes_survives_a_node_created_meanwhile(client, monkeypatch):
    """先数完轮数、再读节点，中间刚好有新节点：列表照样读得出来。"""
    region = await new_region(client)
    counted = RegionService.node_stats

    async def count_then_create(self, region_id):
        stats = await counted(self, region_id)
        await client.post(f"/api/v1/regions/{region_id}/nodes", json={"title": "刚建的", "parent_id": region["rootNodeId"]})
        return stats

    monkeypatch.setattr(RegionService, "node_stats", count_then_create)
    response = await client.get(f"/api/v1/regions/{region['id']}/nodes")
    assert response.status_code == 200
    assert response.json()[-1]["rounds"] == 0
