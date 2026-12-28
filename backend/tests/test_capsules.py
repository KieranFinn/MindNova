"""灵感胶囊：不属于任何区域，最多留二十条，放进区域就是一个独立的起点。"""

import asyncio

from sqlalchemy import text

from app.deps import get_llm_client
from app.main import app
from domain.capsule import CAPSULE_LIMIT
from infra.db import get_db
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
    # 分支和知识都属于区域，先放进去才有
    branch = await client.post(f"/api/v1/nodes/{capsule['id']}/children", json={"title": "分支"})
    card = await client.post(f"/api/v1/nodes/{capsule['id']}/knowledge", json={"messageId": answer["id"]})
    assert branch.status_code == card.status_code == 409 and "放进一个区域" in branch.json()["detail"]


async def test_the_twenty_first_pushes_out_the_one_idle_the_longest(client):
    made = [await new_capsule(client, f"灵感{index}") for index in range(CAPSULE_LIMIT)]
    await ask(client, made[1]["id"], "会消失的问题")
    await ask(client, made[0]["id"], "又聊了一句，就回到最前面")
    assert (await titles(client))[:2] == ["灵感0", "灵感1"]
    for index in range(CAPSULE_LIMIT - 2):
        await new_capsule(client, f"新的{index}")
    assert len(await titles(client)) == CAPSULE_LIMIT and {"灵感0", "灵感1"} <= set(await titles(client))
    await new_capsule(client, "再来一条")
    assert "灵感1" not in await titles(client) and "灵感0" in await titles(client)
    # 对话跟着一起消失，不在数据库里留下没人要的内容
    assert (await client.get(f"/api/v1/nodes/{made[1]['id']}/messages")).status_code == 404
    assert await count("messages") == 2 and await count("nodes") == CAPSULE_LIMIT


async def test_a_capsule_still_answering_is_not_pushed_out(client):
    first = await new_capsule(client, "还在回答")
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0.05)
    answering = asyncio.create_task(
        client.post(f"/api/v1/nodes/{first['id']}/messages?stream=v2", json={"content": "问题"})
    )
    while len((await client.get(f"/api/v1/nodes/{first['id']}/messages")).json()) < 2:
        await asyncio.sleep(0.005)
    for index in range(CAPSULE_LIMIT):
        await new_capsule(client, f"灵感{index}")
    assert "还在回答" in await titles(client)
    assert "event: done" in (await answering).text
    # 刚答完就成了最近的一条，轮到别人消失
    await new_capsule(client, "再来一条")
    assert "还在回答" in await titles(client) and "灵感0" not in await titles(client)
    assert len(await titles(client)) == CAPSULE_LIMIT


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
    assert (await client.post(f"/api/v1/nodes/{node['id']}/knowledge", json={"messageId": before["id"]})).status_code == 200
    assert (await client.post(f"{URL}/{capsule['id']}/adopt", json={"regionId": region["id"]})).status_code == 409

    steps = await steps_of(client, region["id"])
    assert kinds(steps) == ["start", "sent", "ask", "capsule", "branch", "knowledge"]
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
