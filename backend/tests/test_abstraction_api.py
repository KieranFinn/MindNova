"""同级起点、抽象和待探索节点的 HTTP 契约：结构怎么变、哪些内容不许变。"""

import asyncio

from tests.bigbang_helpers import report_body, saved_report
from tests.http_helpers import ask, new_region
from tests.merge_helpers import watch


async def test_abstract_all_roots_keeps_the_original_trees_and_context(client):
    region = await new_region(client, "梯度下降")
    url = f"/api/v1/regions/{region['id']}"
    root = region["rootNodeId"]
    original = await ask(client, root, "步长怎么选")
    child = (await client.post(f"/api/v1/nodes/{root}/children", json={"title": "学习率"})).json()
    await ask(client, root, "第二问")
    await ask(client, child["id"], "分支问题")
    second = (await client.post(f"{url}/roots", json={"title": "牛顿法"})).json()
    assert second["depth"] == 0 and second["parentId"] is None and not second["virtual"]
    report = await saved_report(client, region["id"], await report_body(client, region["id"], root))
    assert not report["stale"]
    layout = {"positions": [{"nodeId": root, "x": -140, "y": 260}]}
    await client.put(f"{url}/layout", json=layout)
    draft = (await client.post(f"{url}/abstract")).json()
    assert draft["parent"] == "优化方法" and not draft["siblings"] and draft["reason"]
    assert len((await client.get(f"{url}/nodes")).json()) == 3
    body = {"draftId": draft["draftId"]}
    results = await asyncio.gather(*(client.post(f"{url}/abstract/apply", json=body) for _ in range(2)))
    assert sorted(item.status_code for item in results) == [200, 409]
    parent = next(item.json() for item in results if item.status_code == 200)
    assert parent["abstractionReason"] == draft["reason"]
    assert (await client.get(f"{url}/analysis/bigbang")).json()["stale"]
    updated = (await client.get(url)).json()
    assert updated["rootNodeId"] == parent["id"] and updated["name"] == region["name"]
    tree = (await client.get(f"{url}/nodes")).json()
    assert {n["id"]: (n["parentId"], n["depth"], n["forkMessageId"]) for n in tree} == {
        parent["id"]: (None, 0, None),
        second["id"]: (parent["id"], 1, None),
        root: (parent["id"], 1, None),
        child["id"]: (root, 2, original["id"]),
    }
    assert not any(n["legacyUnanchored"] or n["virtual"] for n in tree)
    assert (await client.get(f"{url}/layout")).json() == layout
    markdown = (await client.get(f"{url}/export")).text
    assert "- 优化方法（0 轮）\n  - 梯度下降（4 轮）\n    - 学习率（1 轮）\n  - 牛顿法（0 轮）" in markdown
    answer = await ask(client, parent["id"], "有哪些方法")
    assert answer["context"]["inheritedMessages"] == 0
    assert (await client.post(f"/api/v1/nodes/{parent['id']}/knowledge", json={"messageId": answer["id"]})).json()
    assert (await client.get(f"/api/v1/nodes/{root}/knowledge")).json() == []
    assert (await ask(client, root, "再问"))["context"]["inheritedMessages"] == 0
    assert (await ask(client, child["id"], "继续问"))["context"]["inheritedMessages"] == 2
    sibling = (await client.post(f"/api/v1/nodes/{parent['id']}/children", json={"title": "分类"})).json()
    assert sibling["forkMessageId"] == answer["id"] and sibling["depth"] == 1
    assert (await client.delete(f"/api/v1/nodes/{parent['id']}")).status_code == 400


async def test_draft_rejects_changed_or_foreign_roots_and_no_match_leaves_tree_alone(client):
    region = await new_region(client, "梯度下降")
    url = f"/api/v1/regions/{region['id']}"
    other = await new_region(client, "独立区域")
    preview = (await client.post(f"{url}/abstract")).json()
    body = {"draftId": preview["draftId"]}
    wrong = await client.post(f"/api/v1/regions/{other['id']}/abstract/apply", json=body)
    assert wrong.status_code == 409
    for invalid in (" ", "长" * 21):
        assert (await client.post(f"{url}/roots", json={"title": invalid})).status_code == 422
    peer = (await client.post(f"{url}/roots", json={"title": "[无关联]"})).json()
    assert (await client.post(f"{url}/abstract/apply", json=body)).status_code == 409
    refused = (await client.post(f"{url}/abstract")).json()
    assert refused["parent"] is None and refused["draftId"] is None and refused["reason"]
    assert len((await client.get(f"{url}/nodes")).json()) == 2
    assert (await client.delete(f"/api/v1/nodes/{region['rootNodeId']}")).status_code == 200
    assert (await client.get(url)).json()["rootNodeId"] == peer["id"]


async def test_virtual_peer_needs_a_complete_answer_and_confirmation(client):
    region = await new_region(client, "梯度下降")
    url = f"/api/v1/regions/{region['id']}"
    llm = watch({"ABSTRACTION_JSON": {"parent": "优化方法", "reason": "都用来求极值。", "siblings": [
        {"title": "牛顿法", "question": "离最低点远的时候会发散吗？"}, {"title": "坐标下降法", "question": "什么时候会卡住不动？"},
    ]}})
    preview = (await client.post(f"{url}/abstract")).json()
    assert preview["siblings"] == ["牛顿法", "坐标下降法"]
    parent = (await client.post(f"{url}/abstract/apply", json={"draftId": preview["draftId"]})).json()
    assert len(llm.seen) == 1  # 问题和主题是同一次写好的，采用时不再调用
    tree = (await client.get(f"{url}/nodes")).json()
    peers = [node for node in tree if node["virtual"]]
    assert {node["title"]: node["suggestedQuestion"] for node in peers} == {
        "牛顿法": "离最低点远的时候会发散吗？", "坐标下降法": "什么时候会卡住不动？",
    }
    peer = peers[0]
    question = peer["suggestedQuestion"]
    assert peer["parentId"] == parent["id"] and peer["depth"] == 1 and question
    path = f"/api/v1/nodes/{peer['id']}"
    assert (await client.get(f"{path}/messages")).json() == []
    assert (await client.post(f"{path}/confirm")).status_code == 409
    assert (await client.post(f"{path}/children", json={"title": "跳过确认"})).status_code == 409
    await client.post(f"{path}/messages?stream=v2", json={"content": "[模拟中断] 先问"})
    assert (await client.post(f"{path}/confirm")).status_code == 409
    await ask(client, peer["id"], question)  # 建议的问题可以原样发出去
    assert next(n for n in (await client.get(f"{url}/nodes")).json() if n["id"] == peer["id"])["virtual"]
    confirmed = (await client.post(f"{path}/confirm")).json()
    assert not confirmed["virtual"] and confirmed["parentId"] == parent["id"]
    assert confirmed["suggestedQuestion"] is None and confirmed["id"] == peer["id"]
    child = (await client.post(f"{path}/children", json={"title": "继续"})).json()
    assert child["depth"] == 2 and child["forkMessageId"]


async def test_deleting_two_roots_concurrently_keeps_one_entry(client):
    region = await new_region(client)
    url = f"/api/v1/regions/{region['id']}"
    peer = (await client.post(f"{url}/roots", json={"title": "同级"})).json()
    await asyncio.gather(*(client.delete(f"/api/v1/nodes/{key}") for key in (region["rootNodeId"], peer["id"])))
    nodes = (await client.get(f"{url}/nodes")).json()
    assert len(nodes) == 1 and nodes[0]["id"] == (await client.get(url)).json()["rootNodeId"]
