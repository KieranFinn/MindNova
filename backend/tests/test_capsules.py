"""灵感胶囊：显示最近二十条，完整保留对话，放进区域成为独立起点。"""

import asyncio
import sqlite3
from contextlib import closing

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.deps import get_llm_client
from app.backup import back_up, restore
from app.main import app
from infra.db import get_db, init_db
from infra.llm_client import FakeLLMClient
from tests.http_helpers import ask, new_region
from tests.test_history import kinds, steps_of

URL = "/api/v1/capsules"


async def new_capsule(client, title: str = "灵感") -> dict:
    response = await client.post(URL, json={"title": title})
    assert response.status_code == 200, response.text
    return response.json()


async def titles(client) -> list[str]:
    return [item["title"] for item in (await client.get(URL)).json()]


async def count(table: str) -> int:
    async for session in app.dependency_overrides[get_db]():
        return (await session.execute(text(f"SELECT COUNT(*) FROM {table}"))).scalar()


async def test_capsule_is_a_conversation_outside_every_region(client):
    region = await new_region(client, "梯度下降")
    capsule = await new_capsule(client, "梯度会消失吗")
    answer = await ask(client, capsule["id"], "梯度会消失吗")
    assert answer["status"] == "completed" and answer["context"]["inheritedMessages"] == 0
    assert [(item["title"], item["rounds"]) for item in (await client.get(URL)).json()] == [("梯度会消失吗", 1)]
    assert [item["name"] for item in (await client.get("/api/v1/regions")).json()["regions"]] == ["梯度下降"]
    assert len((await client.get(f"/api/v1/regions/{region['id']}/nodes")).json()) == 1
    assert (await client.get(f"/api/v1/regions/{capsule['regionId']}/nodes")).status_code == 404
    # 分支属于区域，先放进去才有
    branch = await client.post(f"/api/v1/nodes/{capsule['id']}/children", json={"title": "分支"})
    assert branch.status_code == 409 and "放进一个区域" in branch.json()["detail"]


async def test_the_twenty_first_keeps_every_conversation_and_recall_only_touches_the_chosen_one(client):
    first = await new_capsule(client, "最早一条")
    key = first["id"]
    await ask(client, key, "问题只有这里有")
    before = (await client.get(f"/api/v1/nodes/{key}/messages")).json()
    for index in range(20):
        await new_capsule(client, f"新的{index}")
    recent = [f"新的{i}" for i in reversed(range(20))]
    assert await titles(client) == [*recent, first["title"]]
    assert await count("messages") == 2 and await count("nodes") == 21
    recalled = (await client.post(f"{URL}/{key}/recall")).json()
    assert recalled["createdAt"] == first["createdAt"] and recalled["rounds"] == 1
    assert await titles(client) == [first["title"], *recent]
    assert (await client.get(f"/api/v1/nodes/{key}/messages")).json() == before
    assert (await client.delete(f"{URL}/{key}")).status_code == 200
    assert (await client.post(f"{URL}/{key}/recall")).status_code == 404
    assert await titles(client) == recent and await count("messages") == 0


async def test_search_is_literal_local_and_excludes_adopted_and_region_conversations(client):
    region = await new_region(client, "区域内的标题")
    await ask(client, region["rootNodeId"], "只在区域里 27%_X")
    key = (await new_capsule(client, "胶囊的独特标题"))["id"]
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(response="另一个内容只在回答里", chunk_delay=0)
    await ask(client, key, "前" * 300 + "27%_X" + "后" * 300)
    await new_capsule(client, "不相关")
    async def find(query):
        return (await client.post(f"{URL}/search", json={"query": query})).json()
    assert await find("独特标题") == [{"id": key, "excerpt": None}]
    assert await find("只在回答里") == [{"id": key, "excerpt": "另一个内容只在回答里"}]
    hit, = await find(" 27%_x ")
    assert hit["id"] == key and "27%_X" in hit["excerpt"] and len(hit["excerpt"]) <= 65
    assert await find("%_") == [hit | {"excerpt": "前" * 22 + "27%_X" + "后" * 35}]
    assert await find("区域内") == []
    for invalid in ["", " ", "\x00", "超" * 121]:
        assert (await client.post(f"{URL}/search", json={"query": invalid})).status_code == 422
    assert (await client.post(f"{URL}/{key}/adopt", json={"regionId": region["id"]})).status_code == 200
    assert await find("27%_X") == [] and await find("独特标题") == []
    assert (await client.post(f"{URL}/{key}/recall")).status_code == 409
    assert (await client.post(f"{URL}/{region['rootNodeId']}/recall")).status_code == 409
    assert await titles(client) == ["不相关"]


async def test_old_capsules_survive_backup_restore_and_reopening(client, tmp_path):
    key = (await new_capsule(client, "旧的灵感"))["id"]
    answer = await ask(client, key, "备份里的提问")
    for i in range(21):
        await new_capsule(client, f"后来的灵感{i}")
    snapshot = back_up(tmp_path / "api.db", tmp_path / "capsules.db")
    assert (await client.delete(f"{URL}/{key}")).status_code == 200
    copy = tmp_path / "reopened.db"
    restore(copy, snapshot)
    engine = create_async_engine(f"sqlite+aiosqlite:///{copy}")
    try:
        await init_db(engine)
        await init_db(engine)
    finally:
        await engine.dispose()
    with closing(sqlite3.connect(copy)) as db:
        assert db.execute("SELECT COUNT(*) FROM nodes WHERE region_id='capsules'").fetchone() == (22,)
        assert db.execute("SELECT content FROM messages WHERE node_id=? ORDER BY seq", (key,)).fetchall() == [
            ("备份里的提问",), (answer["content"],),
        ]


async def test_a_capsule_still_answering_is_not_pushed_out(client):
    first = await new_capsule(client, "还在回答")
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0.05)
    answering = asyncio.create_task(
        client.post(f"/api/v1/nodes/{first['id']}/messages?stream=v2", json={"content": "问题"})
    )
    while len((await client.get(f"/api/v1/nodes/{first['id']}/messages")).json()) < 2:
        await asyncio.sleep(0.005)
    for index in range(20):
        await new_capsule(client, f"灵感{index}")
    assert "还在回答" in await titles(client)
    assert "event: done" in (await answering).text
    # 刚答完就成了最近的一条，其他对话也都保留。
    await new_capsule(client, "再来一条")
    assert "还在回答" in await titles(client) and "灵感0" in await titles(client)
    assert len(await titles(client)) == 22


async def test_dropping_into_a_region_makes_an_isolated_start_that_keeps_its_conversation(client):
    region = await new_region(client, "梯度下降")
    url, root = f"/api/v1/regions/{region['id']}", region["rootNodeId"]
    await ask(client, root, "步长怎么选")
    capsule = await new_capsule(client, "牛顿法快在哪")
    before = await ask(client, capsule["id"], "牛顿法快在哪")
    await ask(client, capsule["id"], "代价是什么")

    node = (await client.post(f"{URL}/{capsule['id']}/adopt", json={"regionId": region["id"], "x": 300, "y": -20})).json()

    assert node["id"] == capsule["id"] and node["regionId"] == region["id"]
    assert node["rounds"] == 2
    assert node["parentId"] is None and node["depth"] == 0 and not node["virtual"]
    assert await titles(client) == []
    tree = (await client.get(f"{url}/nodes")).json()
    assert [(item["title"], item["rounds"], item["parentId"]) for item in tree] == [
        ("梯度下降", 1, None), ("牛顿法快在哪", 2, None),
    ]
    assert (await client.get(url)).json()["rootNodeId"] == root
    assert (await client.get(f"{url}/layout")).json()["positions"] == [{"nodeId": node["id"], "x": 300, "y": -20}]
    messages = (await client.get(f"/api/v1/nodes/{node['id']}/messages")).json()
    assert len(messages) == 4 and messages[1]["id"] == before["id"]
    # 之后和普通节点一样
    child = await client.post(f"/api/v1/nodes/{node['id']}/children", json={"title": "拟牛顿", "forkMessageId": before["id"]})
    assert child.json()["depth"] == 1
    assert (await client.post(f"{URL}/{capsule['id']}/adopt", json={"regionId": region["id"]})).status_code == 409

    steps = await steps_of(client, region["id"])
    assert kinds(steps) == ["start", "sent", "ask", "capsule", "branch"]
    assert steps[1]["data"]["question"] == steps[2]["data"]["question"]
    assert not any(step["inferred"] for step in steps)
    dropped = steps[3]
    assert dropped["texts"] == ["牛顿法快在哪", "代价是什么"]
    assert [item["status"] for item in dropped["data"]["asked"]] == ["completed", "completed"]
    assert dropped["data"]["position"] == {"nodeId": node["id"], "x": 300, "y": -20}


async def test_dropping_while_it_is_answering_keeps_the_answer_and_the_record(client):
    region = await new_region(client)
    capsule = await new_capsule(client)
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0.02)
    answering = asyncio.create_task(
        client.post(f"/api/v1/nodes/{capsule['id']}/messages?stream=v2", json={"content": "问题"})
    )
    while len((await client.get(f"/api/v1/nodes/{capsule['id']}/messages")).json()) < 2:
        await asyncio.sleep(0.005)
    assert (await client.post(f"{URL}/{capsule['id']}/adopt", json={"regionId": region["id"]})).status_code == 200
    assert "event: done" in (await answering).text
    steps = await steps_of(client, region["id"])
    assert kinds(steps) == ["start", "capsule", "ask"] and not any(step["inferred"] for step in steps)
    assert steps[1]["data"]["asked"] == [] and steps[1]["data"]["position"] is None


async def test_older_than_the_region_it_joins_still_rebuilds_in_order(client):
    capsule = await new_capsule(client, "先有的灵感")
    await ask(client, capsule["id"], "问题")
    region = await new_region(client, "后建的区域")
    await client.post(f"{URL}/{capsule['id']}/adopt", json={"regionId": region["id"]})
    async for session in app.dependency_overrides[get_db]():
        await session.execute(text("DELETE FROM region_steps"))
        await session.commit()
    steps = await steps_of(client, region["id"])
    assert [(step["kind"], step["nodeId"]) for step in steps] == [
        ("start", region["rootNodeId"]), ("root", capsule["id"]), ("ask", capsule["id"]),
    ]


async def test_refused_drops_and_deletes_change_nothing(client):
    region = await new_region(client)
    capsule = await new_capsule(client)
    adopt = f"{URL}/{capsule['id']}/adopt"
    assert (await client.post(adopt, json={"regionId": "没有"})).status_code == 404
    assert (await client.post(f"{URL}/没有/adopt", json={"regionId": region["id"]})).status_code == 404
    assert (await client.post(f"{URL}/{region['rootNodeId']}/adopt", json={"regionId": region["id"]})).status_code == 409
    assert (await client.delete(f"{URL}/{region['rootNodeId']}")).status_code == 409
    assert (await client.post(URL, json={"title": "   "})).status_code == 422
    assert await titles(client) == ["灵感"] and kinds(await steps_of(client, region["id"])) == ["start"]
    assert (await client.delete(f"{URL}/{capsule['id']}")).status_code == 200
    assert await titles(client) == [] and await count("nodes") == 1
