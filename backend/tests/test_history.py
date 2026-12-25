"""演化记录：每个动作一步，改没改成和记没记上永远一致；没记到的能推算出来，并且如实标明。"""

import asyncio
import random
import uuid

import pytest
from sqlalchemy import text

from app.deps import get_llm_client
from app.main import app
from infra.db import get_db
from infra.llm_client import FakeLLMClient
from services import history_service
from tests.http_helpers import ask, new_region, post_and_hang_up


async def steps_of(client, region_id: str) -> list[dict]:
    response = await client.get(f"/api/v1/regions/{region_id}/timeline")
    assert response.status_code == 200, response.text
    return response.json()


def kinds(steps: list[dict]) -> list[str]:
    return [step["kind"] for step in steps]


async def stop_midway(client, node_id: str, content: str, request_id: str) -> None:
    """说到一半按停止。模型要说得慢一点，否则还没来得及停就说完了。"""
    fast = app.dependency_overrides[get_llm_client]
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0.02)
    body = {"content": content, "request_id": request_id}
    stream = await post_and_hang_up(f"/api/v1/nodes/{node_id}/messages?stream=v2", body, after="event: delta")
    assert "event: done" not in stream
    app.dependency_overrides[get_llm_client] = fast


async def run_sql(statement: str) -> None:
    """模拟没有演化记录的旧版本：绕过应用，直接改数据库。"""
    async for session in app.dependency_overrides[get_db]():
        await session.execute(text(statement))
        await session.commit()


async def test_every_action_becomes_one_step_in_order(client):
    region = await new_region(client, "梯度下降")
    url, root = f"/api/v1/regions/{region['id']}", region["rootNodeId"]
    answer = await ask(client, root, "步长怎么选")
    child = (await client.post(f"/api/v1/nodes/{root}/children", json={"title": "学习率"})).json()
    await client.patch(f"/api/v1/nodes/{child['id']}", json={"title": "学习率衰减"})
    await client.patch(f"/api/v1/nodes/{child['id']}", json={"title": "学习率衰减"})
    card = (await client.post(f"/api/v1/nodes/{root}/knowledge", json={"messageId": answer["id"]})).json()[0]
    await client.post(f"/api/v1/nodes/{root}/knowledge", json={"messageId": answer["id"]})
    await client.delete(f"/api/v1/nodes/{root}/knowledge/{card['id']}")
    draft = (await client.post(f"{url}/abstract")).json()
    parent = (await client.post(f"{url}/abstract/apply", json={"draftId": draft["draftId"]})).json()
    nodes = (await client.get(f"{url}/nodes")).json()
    idea = next(node for node in nodes if node["virtual"])
    await ask(client, idea["id"], "我自己想的问题")
    await client.post(f"/api/v1/nodes/{idea['id']}/confirm")
    second = (await client.post(f"{url}/roots", json={"title": "凸优化"})).json()
    await client.put(f"{url}/layout", json={"positions": [{"nodeId": root, "x": 5, "y": 6}]})
    await client.put(f"{url}/layout", json={"positions": [{"nodeId": second["id"], "x": 7, "y": 8}]})
    await client.delete(f"{url}/layout")
    await client.delete(f"{url}/layout")
    await ask(client, child["id"], "怎么衰减")
    await client.post(f"{url}/analysis/bigbang")
    await client.patch(url, json={"name": "优化"})
    await client.patch(url, json={"description": "只改描述不算演化"})
    await client.delete(f"/api/v1/nodes/{child['id']}")

    steps = await steps_of(client, region["id"])

    assert kinds(steps) == [
        "start", "ask", "branch", "rename", "knowledge", "forget", "abstract", "ask", "confirm", "root",
        "move", "tidy", "ask", "report", "rename_region", "delete",
    ]
    assert not any(step["inferred"] for step in steps)
    by_kind = {step["kind"]: step for step in steps}
    assert by_kind["start"]["data"] == {"title": "梯度下降", "name": "梯度下降"}
    assert steps[1]["texts"] == ["步长怎么选"] and steps[1]["data"]["answer"] == answer["id"]
    assert by_kind["branch"]["data"] == {"title": "学习率", "parent": root, "fork": answer["id"]}
    assert by_kind["rename"]["data"] == {"before": "学习率", "title": "学习率衰减"}
    assert by_kind["knowledge"]["data"]["cards"] == [card["id"]] and by_kind["knowledge"]["texts"] == []
    assert by_kind["abstract"]["nodeId"] == parent["id"] and by_kind["abstract"]["data"]["children"] == [root]
    assert [item["title"] for item in by_kind["abstract"]["data"]["suggestions"]] == draft["siblings"]
    # 连着拖了两下，算一步
    assert {item["nodeId"] for item in by_kind["move"]["data"]["positions"]} == {root, second["id"]}
    assert "离线演示" in by_kind["report"]["texts"][0]
    # 删掉的分支里问过什么，不再显示
    assert steps[12]["nodeId"] == child["id"] and steps[12]["texts"] == []
    assert by_kind["delete"]["data"] == {"title": "学习率衰减", "nodes": [child["id"]]}


async def test_refused_actions_leave_no_step(client):
    region = await new_region(client)
    root = region["rootNodeId"]
    assert (await client.delete(f"/api/v1/nodes/{root}")).status_code == 400
    assert (await client.post(f"/api/v1/nodes/{root}/children", json={"title": "分支", "forkMessageId": "没有"})).status_code == 404
    assert (await client.patch(f"/api/v1/nodes/{root}", json={"title": "   "})).status_code == 400
    assert (await client.post(f"/api/v1/nodes/{root}/confirm")).status_code == 409
    assert kinds(await steps_of(client, region["id"])) == ["start"]


async def test_stopped_answer_is_recorded_once_and_again_when_it_completes(client):
    region = await new_region(client)
    url = f"/api/v1/nodes/{region['rootNodeId']}/messages?stream=v2"
    await stop_midway(client, region["rootNodeId"], "问题", "r1")
    stopped = await steps_of(client, region["id"])
    assert kinds(stopped) == ["start", "ask"] and stopped[1]["data"]["status"] == "interrupted"
    assert not stopped[1]["inferred"]

    await client.post(url, json={"content": "问题", "request_id": "r1"})
    steps = await steps_of(client, region["id"])
    assert [step["data"]["status"] for step in steps[1:]] == ["interrupted", "completed"]
    assert steps[1]["data"]["question"] == steps[2]["data"]["question"]


async def test_watching_or_deleting_while_it_is_answering(client):
    """回答到一半时打开回放，不能把这一问当成漏记的；这时删掉分支，也不会再冒出一步提问。"""
    region = await new_region(client)
    child = (await client.post(f"/api/v1/nodes/{region['rootNodeId']}/children", json={"title": "分支"})).json()
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0.02)
    answering = asyncio.create_task(
        client.post(f"/api/v1/nodes/{child['id']}/messages?stream=v2", json={"content": "问题"})
    )
    while len((await client.get(f"/api/v1/nodes/{child['id']}/messages")).json()) < 2:
        await asyncio.sleep(0.005)
    assert kinds(await steps_of(client, region["id"])) == ["start", "branch"]
    await client.delete(f"/api/v1/nodes/{child['id']}")
    await answering
    assert kinds(await steps_of(client, region["id"])) == ["start", "branch", "delete"]


async def test_answers_finishing_together_in_an_old_region_fill_the_gap_only_once(client):
    region = await new_region(client)
    root = region["rootNodeId"]
    await ask(client, root, "以前的问题")
    nodes = [(await client.post(f"/api/v1/nodes/{root}/children", json={"title": f"分支{i}"})).json() for i in range(4)]
    await run_sql("DELETE FROM region_steps")
    await asyncio.gather(*(ask(client, node["id"], "同时问") for node in nodes))
    steps = await steps_of(client, region["id"])
    assert sorted(kinds(steps)) == sorted(["start", "ask", *["branch"] * 4, *["ask"] * 4])
    assert [step["inferred"] for step in steps] == [True] * 6 + [False] * 4


async def test_region_from_before_recording_is_rebuilt_and_marked(client):
    region = await new_region(client, "梯度下降")
    url, root = f"/api/v1/regions/{region['id']}", region["rootNodeId"]
    answer = await ask(client, root, "步长怎么选")
    await client.post(f"{url}/roots", json={"title": "牛顿法"})
    await client.post(f"/api/v1/nodes/{root}/children", json={"title": "学习率"})
    await client.post(f"/api/v1/nodes/{root}/knowledge", json={"messageId": answer["id"]})
    draft = (await client.post(f"{url}/abstract")).json()
    await client.post(f"{url}/abstract/apply", json={"draftId": draft["draftId"]})
    again = (await client.post(f"{url}/abstract")).json()
    top = (await client.post(f"{url}/abstract/apply", json={"draftId": again["draftId"]})).json()
    idea = next(node for node in (await client.get(f"{url}/nodes")).json() if node["virtual"])
    await ask(client, idea["id"], "我自己想的问题")
    await client.post(f"/api/v1/nodes/{idea['id']}/confirm")
    await client.post(f"/api/v1/nodes/{top['id']}/children", json={"title": "后来加的"})
    # 真人不可能在采用抽象后的一秒之内再加一个，测试里快得多
    await run_sql("UPDATE nodes SET created_at = datetime(created_at, '+1 minute') WHERE title = '后来加的'")
    await client.put(f"{url}/layout", json={"positions": [{"nodeId": root, "x": 5, "y": 6}]})
    recorded = await steps_of(client, region["id"])

    await run_sql("DELETE FROM region_steps")
    rebuilt = await steps_of(client, region["id"])

    assert all(step["inferred"] for step in rebuilt) and not any(step["inferred"] for step in recorded)
    # 这一路没有改名和删除，推算出来的应该和当时记下的一模一样
    assert [(s["kind"], s["nodeId"], s["data"], s["texts"]) for s in rebuilt] == [
        (s["kind"], s["nodeId"], s["data"], s["texts"]) for s in recorded
    ]
    assert await steps_of(client, region["id"]) == rebuilt


async def test_changes_made_by_an_older_version_show_up_at_the_end(client):
    region = await new_region(client, "旧名字")
    url, root = f"/api/v1/regions/{region['id']}", region["rootNodeId"]
    answer = await ask(client, root, "问题")
    await client.post(f"/api/v1/nodes/{root}/knowledge", json={"messageId": answer["id"]})
    gone = (await client.post(f"/api/v1/nodes/{root}/children", json={"title": "要删的"})).json()
    await client.put(f"{url}/layout", json={"positions": [{"nodeId": root, "x": 5, "y": 6}]})
    before = len(await steps_of(client, region["id"]))
    await run_sql(f"DELETE FROM nodes WHERE id = '{gone['id']}'")
    await run_sql("DELETE FROM knowledge_cards")
    await run_sql("DELETE FROM node_layouts")
    await run_sql("UPDATE nodes SET title = '新标题'")
    await run_sql("UPDATE regions SET name = '新名字'")
    late = (await steps_of(client, region["id"]))[before:]
    assert kinds(late) == ["delete", "forget", "rename", "rename_region", "tidy"]
    assert all(step["inferred"] for step in late)
    assert late[0]["data"] == {"title": "要删的", "nodes": [gone["id"]]}
    assert len(await steps_of(client, region["id"])) == before + 5


async def test_deleting_a_region_deletes_its_steps(client):
    keep, drop = await new_region(client, "留下"), await new_region(client, "删掉")
    await client.delete(f"/api/v1/regions/{drop['id']}")
    assert (await client.get(f"/api/v1/regions/{drop['id']}/timeline")).status_code == 404
    async for session in app.dependency_overrides[get_db]():
        owners = (await session.execute(text("SELECT DISTINCT region_id FROM region_steps"))).scalars().all()
        assert owners == [keep["id"]]


async def test_unreadable_old_data_never_blocks_saving_an_answer(client, monkeypatch):
    region = await new_region(client)

    def broken(now, steps):
        raise KeyError("旧数据缺了东西")

    monkeypatch.setattr(history_service, "missing_steps", broken)
    answer = await ask(client, region["rootNodeId"], "问题")
    assert answer["status"] == "completed"
    assert kinds(await steps_of(client, region["id"])) == ["start", "ask"]


@pytest.mark.parametrize("seed", range(6))
async def test_random_use_never_drifts_from_the_real_tree(client, seed):
    """乱点一通之后，记录里不该有任何对不上、要靠推算来补的地方。"""
    dice = random.Random(seed)
    region = await new_region(client, "梯度下降")
    url = f"/api/v1/regions/{region['id']}"

    for turn in range(28):
        nodes = (await client.get(f"{url}/nodes")).json()
        node = dice.choice(nodes)
        path = f"/api/v1/nodes/{node['id']}"
        action = dice.choice(["ask", "ask", "child", "root", "rename", "delete", "abstract", "confirm", "card", "forget", "move", "tidy", "report", "stop", "capsule", "merge", "merge", "dissolve", "extend", "place", "place"])
        if action == "ask" and node["lockedBy"]:
            await client.post(f"{path}/messages?stream=v2", json={"content": "只能看的，问不进去"})
        elif action == "ask":
            await ask(client, node["id"], f"问题{turn}")
        elif action == "stop" and not node["lockedBy"]:
            await stop_midway(client, node["id"], f"半截{turn}", f"stop{turn}")
        elif action == "child":
            await client.post(f"{path}/children", json={"title": f"分支{turn}"})
        elif action == "root":
            await client.post(f"{url}/roots", json={"title": f"起点{turn}"})
        elif action == "rename":
            await client.patch(path, json={"title": f"改名{turn}"})
        elif action == "delete" and turn % 3 == 0:
            await client.delete(path)
        elif action == "abstract" and len(nodes) < 12:
            draft = (await client.post(f"{url}/abstract")).json()
            if "draftId" in draft:  # 有起点正在融合时不能抽象
                await client.post(f"{url}/abstract/apply", json={"draftId": draft["draftId"]})
        elif action == "confirm":
            await client.post(f"{path}/confirm")
        elif action == "card":
            answers = [m for m in (await client.get(f"{path}/messages")).json() if m["role"] == "assistant"]
            if answers:
                await client.post(f"{path}/knowledge", json={"messageId": answers[-1]["id"]})
        elif action == "forget":
            for card in (await client.get(f"{path}/knowledge")).json()[:1]:
                await client.delete(f"{path}/knowledge/{card['id']}")
        elif action == "move":
            await client.put(f"{url}/layout", json={"positions": [{"nodeId": node["id"], "x": turn, "y": 0.1 * turn}]})
        elif action == "tidy":
            await client.delete(f"{url}/layout")
        elif action == "capsule":
            capsule = (await client.post("/api/v1/capsules", json={"title": f"灵感{turn}"})).json()
            await ask(client, capsule["id"], f"灵感问题{turn}")
            if dice.random() < 0.5:
                await stop_midway(client, capsule["id"], f"灵感半截{turn}", f"capsule{turn}")
            place = {"x": turn, "y": turn} if dice.random() < 0.5 else {}
            await client.post(f"/api/v1/capsules/{capsule['id']}/adopt", json={"regionId": region["id"], **place})
        elif action == "report":
            await client.post(f"{url}/analysis/bigbang")
        elif action == "merge" and len(nodes) > 1:
            other = dice.choice([item for item in nodes if item["id"] != node["id"]])
            draft = await client.post(f"{url}/merges/preview", json={"sourceIds": [node["id"], other["id"]]})
            if draft.status_code == 200:
                merged = await client.post(f"{url}/merges/apply", json={
                    "id": str(uuid.uuid4()), "nodeId": str(uuid.uuid4()), "draftId": draft.json()["draftId"], "selectedIds": ["a1", "b1"],
                })
                assert merged.status_code == 200, merged.text
        elif action == "place":
            await client.put(f"{path}/placement", json={"placement": dice.choice(["main", "independent"])})
        elif action == "dissolve":
            for item in nodes:
                if item["lockedBy"]:
                    await client.post(f"{url}/merges/{item['lockedBy']}/dissolve")
        elif action == "extend":
            answers = [m for m in (await client.get(f"{path}/messages")).json() if m["role"] == "assistant" and m["status"] == "completed"]
            if answers:
                await client.post(f"{url}/extensions", json={
                    "sourceId": dice.choice(nodes)["id"], "targetId": node["id"], "forkMessageId": answers[-1]["id"], "title": f"延伸{turn}",
                })

    steps = await steps_of(client, region["id"])
    assert [step["kind"] for step in steps if step["inferred"]] == []

    # 记录丢了再推算：至少能推出现在有的全部节点，而且只推算一次
    await run_sql("DELETE FROM region_steps")
    rebuilt = await steps_of(client, region["id"])
    born = {step["nodeId"] for step in rebuilt if step["kind"] in ("start", "root", "branch", "abstract", "merge", "extend")}
    born |= {item["id"] for step in rebuilt for item in step["data"].get("suggestions", [])}
    assert born == {node["id"] for node in (await client.get(f"{url}/nodes")).json()}
    assert rebuilt[0]["kind"] == "start"
    assert await steps_of(client, region["id"]) == rebuilt
