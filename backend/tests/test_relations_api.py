"""寻找联系的接口：看得全、指得准，而且只看不改、不花钱。"""

import asyncio
import threading

import pytest
from sqlalchemy import text

from app.deps import get_llm_client
from app.main import app
from domain.message import OFFLINE_NOTE
from domain.relation_search import Stopped
from infra.db import Base, get_db
from infra.llm_client import FakeLLMClient
from services import relation_service
from tests.legacy_graph import legacy_graph_client as client
from tests.legacy_graph import legacy
from tests.http_helpers import ask, new_region, post_and_hang_up


async def find(client, region_id: str, status: int = 200, **body) -> dict:
    response = await client.post(f"/api/v1/regions/{region_id}/relations/preview", json=body)
    assert response.status_code == status, response.text
    return response.json()


async def root(client, region: dict, title: str, *questions: str) -> str:
    node = (await client.post(f"/api/v1/regions/{region['id']}/roots", json={"title": title})).json()
    for question in questions:
        await ask(client, node["id"], question)
    return node["id"]


async def everything() -> dict[str, list[str]]:
    async for session in app.dependency_overrides[get_db]():
        return {
            name: sorted(map(str, (await session.execute(text(f"SELECT * FROM {name}"))).all())) for name in Base.metadata.tables
        }
    raise AssertionError


async def training(client) -> tuple[dict, str, str, str]:
    region = await new_region(client, "训练")
    await ask(client, region["rootNodeId"], "随便聊聊别的事情")
    rate = await root(client, region, "学习率", "😀 步长太大会反复越过最低点，损失曲线来回震荡")
    batch = await root(client, region, "小批量训练", "先说点无关的", "样本过少时损失曲线也会跟着震荡", "再说点别的内容")
    podcast = await root(client, region, "录播客", "先买一支动圈话筒和监听耳机")
    return region, rate, batch, podcast


async def test_it_shows_what_both_sides_said_and_where(client):
    region, rate, batch, _ = await training(client)
    found = await find(client, region["id"], focusId=rate)
    assert found["total"] == 1 and found["coverage"] == {
        "eligible": 4, "skipped": 0, "complete": True, "unconfirmed": 0, "unanswered": 0, "leftOutQuestions": 0, "connected": 0,
    }
    item = found["items"][0]
    assert (item["fromId"], item["toId"], item["kind"], item["method"]) == (rate, batch, "candidate", "terms-v1")
    assert item["words"] == ["损失曲线", "震荡"] and item["reason"] == "两边都说到「损失曲线」、「震荡」"
    for side, node_id in (("from", rate), ("to", batch)):
        evidence, = item["evidence"][side]
        messages = {message["id"]: message for message in (await client.get(f"/api/v1/nodes/{node_id}/messages")).json()}
        content = messages[evidence["messageId"]]["content"]
        # 位置按字算，表情符号也只占一个
        assert content[evidence["start"]:evidence["end"]].startswith("损失曲线") and evidence["quote"] in content
        assert evidence["nodeId"] == node_id and messages[evidence["messageId"]]["seq"] == evidence["seq"]


async def test_the_whole_region_lists_each_pair_once_and_the_limit_only_hides(client):
    region, rate, batch, podcast = await training(client)
    third = await root(client, region, "动量", "动量能压住损失曲线的震荡")
    whole = await find(client, region["id"])
    pairs = [tuple(sorted((item["fromId"], item["toId"]))) for item in whole["items"]]
    assert sorted(pairs) == sorted(tuple(sorted(pair)) for pair in ((rate, batch), (rate, third), (batch, third)))
    assert not any(podcast in pair for pair in pairs)
    fewer = await find(client, region["id"], limit=1)
    assert fewer["items"] == whole["items"][:1] and fewer["total"] == whole["total"] == 3


async def test_what_is_on_one_path_already_is_not_suggested_again(client):
    region = await new_region(client, "损失曲线震荡")
    top = region["rootNodeId"]
    await ask(client, top, "损失曲线为什么震荡")
    children = []
    for title in ("左", "右"):
        child = (await client.post(f"/api/v1/nodes/{top}/children", json={"title": title})).json()["id"]
        await ask(client, child, f"{title}边的损失曲线震荡")
        children.append(child)
    found = await find(client, region["id"], focusId=children[0])
    # 父节点的话分支里本来就看得到；两个分支各聊各的，才值得推荐
    assert [item["toId"] for item in found["items"]] == [children[1]] and found["coverage"]["connected"] == 1
    assert (await find(client, region["id"], focusId=top))["items"] == []


async def test_sharing_only_the_parent_is_not_a_reason(client):
    region = await new_region(client, "共同的开头")
    await ask(client, region["rootNodeId"], "损失曲线为什么来回震荡")
    for title, question in (("播客", "先买动圈话筒"), ("育苗", "番茄多晒太阳")):
        child = (await client.post(f"/api/v1/nodes/{region['rootNodeId']}/children", json={"title": title})).json()
        await ask(client, child["id"], question)
    assert (await find(client, region["id"]))["items"] == []


async def test_unconfirmed_and_unanswered_nodes_are_counted_and_left_out(client):
    region = await new_region(client, "梯度下降")
    await ask(client, region["rootNodeId"], "损失曲线为什么震荡")
    draft = (await client.post(f"/api/v1/regions/{region['id']}/abstract")).json()
    await client.post(f"/api/v1/regions/{region['id']}/abstract/apply", json={"draftId": draft["draftId"]})
    await root(client, region, "损失曲线震荡")
    coverage = (await find(client, region["id"]))["coverage"]
    assert (coverage["eligible"], coverage["unconfirmed"], coverage["unanswered"], coverage["skipped"]) == (1, 2, 2, 4)
    empty = await find(client, region["id"], focusId=draft["nodeIds"][0])
    assert empty["items"] == [] and empty["total"] == 0


async def test_it_never_calls_a_model_and_never_writes(client):
    region, rate, *_ = await training(client)
    app.dependency_overrides[get_llm_client] = lambda: pytest.fail("不该用到模型")
    before = await everything()
    assert (await find(client, region["id"], focusId=rate))["items"] and (await find(client, region["id"]))["items"]
    assert await everything() == before


async def test_the_revision_changes_with_the_words_not_with_the_layout(client):
    region, rate, *_ = await training(client)
    first = (await find(client, region["id"], focusId=rate))["revision"]
    await client.put(f"/api/v1/regions/{region['id']}/layout", json={"positions": [{"nodeId": rate, "x": 9, "y": 9}]})
    assert (await find(client, region["id"]))["revision"] == first
    await ask(client, rate, "又问了一句")
    assert (await find(client, region["id"]))["revision"] != first


async def test_wrong_places_are_refused(client):
    region, rate, *_ = await training(client)
    other = await new_region(client, "别的区域")
    await find(client, "没有", status=404)
    await find(client, region["id"], status=404, focusId="没有")
    await find(client, region["id"], status=422, focusId=other["rootNodeId"])
    await find(client, region["id"], status=422, mode="remote")
    await find(client, region["id"], status=422, limit=0)
    capsule = (await client.post("/api/v1/capsules", json={"title": "灵感"})).json()
    await find(client, region["id"], status=422, focusId=capsule["id"])
    await find(client, capsule["regionId"], status=404)


async def test_closing_the_preview_stops_the_work(client, monkeypatch):
    region, *_ = await training(client)
    started, ended = asyncio.Event(), []
    loop = asyncio.get_running_loop()

    def endless(nodes, messages, focus_id, limit, stopped: threading.Event):
        loop.call_soon_threadsafe(started.set)
        ended.append(stopped.wait(4))
        raise Stopped

    monkeypatch.setattr(relation_service, "_search", endless)
    await post_and_hang_up(f"/api/v1/regions/{region['id']}/relations/preview", {}, started, application=legacy)
    assert ended == [True]


def test_the_offline_answer_still_says_what_the_filter_looks_for():
    assert FakeLLMClient(chunk_delay=0)._answer("", "问题").endswith(OFFLINE_NOTE)


async def test_r01_deep_branch_same_name_elsewhere_and_answered_ghost_have_distinct_scope(client):
    r = await new_region(client, "梯度下降")
    base = f"/api/v1/regions/{r['id']}"
    preview = (await client.post(base + "/abstract")).json()
    assert (await client.post(base + "/abstract/apply", json={"draftId": preview["draftId"]})).is_success
    parent, suggested, other = preview["nodeIds"]
    line = "散热器的金属表面如何降低接触热阻"
    await ask(client, parent, "想对不同方法的收敛速度做比较")
    await ask(client, r["rootNodeId"], "步长由谁决定")
    await ask(client, suggested, line)
    branch = await client.post(f"/api/v1/nodes/{r['rootNodeId']}/children", json={"title": "金属表面"})
    deep = branch.json()["id"]
    await ask(client, deep, line)
    peer = await root(client, r, "同级", line)
    empty = await root(client, r, "没有回答")
    elsewhere = await new_region(client, "金属表面")
    await ask(client, elsewhere["rootNodeId"], line)
    found = await find(client, r["id"])
    assert found["coverage"]["eligible"] == 4
    assert {k: found["coverage"][k] for k in ["skipped", "unconfirmed", "unanswered"]} == {
        "skipped": 3, "unconfirmed": 2, "unanswered": 1,
    }
    pairs = [{x["fromId"], x["toId"]} for x in found["items"]]
    assert {deep, peer} in pairs
    assert not set.union(*pairs).intersection([suggested, other, empty, elsewhere["rootNodeId"]])
    assert (await find(client, r["id"], focusId=deep))["items"][0]["toId"] == peer


async def test_r02_twenty_one_turns_locate_the_middle_and_do_not_count_its_copy_twice(client):
    r = await new_region(client, "材料记录")
    line = "🧪 散热器的金属表面如何降低接触热阻"
    focus = r["rootNodeId"]
    for index in range(21):
        await ask(client, focus, line if index == 10 else f"第 {index + 1} 天的番茄苗需要多少阳光")
    messages = (await client.get(f"/api/v1/nodes/{focus}/messages")).json()
    middle, = [m for m in messages if m["content"] == line]
    assert middle["seq"] == 21
    peer = await root(client, r, "散热", line)
    item, = (await find(client, r["id"], focusId=focus))["items"]
    source, = item["evidence"]["from"]
    assert (source["nodeId"], source["messageId"], source["seq"]) == (focus, middle["id"], middle["seq"])
    assert 0 <= source["start"] < source["end"] <= len(line)
    assert line[source["start"]:source["end"]] in source["quote"] and source["quote"] in line
    await ask(client, focus, line)
    await ask(client, peer, line)
    repeat, = (await find(client, r["id"], focusId=focus))["items"]
    assert repeat["rankScore"] == pytest.approx(item["rankScore"], abs=1e-8)
    assert repeat["evidence"] == item["evidence"]
