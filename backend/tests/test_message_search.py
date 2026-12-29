"""只在本机的已落库正文查找：来源、分页和归属。不通过模型。"""

import pytest

from app.deps import get_llm_client
from app.main import app
from tests.http_helpers import ask, new_region

URL = "/api/v1/search/messages"


async def test_search_anchor_and_boundaries(client):
    left = await new_region(client, "甲")
    right = await new_region(client, "乙")
    capsule = (await client.post("/api/v1/capsules", json={"title": "独立"})).json()
    nodes = [left["rootNodeId"], right["rootNodeId"], capsule["id"]]
    for node in nodes:
        await ask(client, node, "海图" * 35 + "🌙Needle%_比较" + "甲乙" * 80)
    # 即使模型依赖不可用也能搜索。查询不会触发生成。
    old = app.dependency_overrides.get(get_llm_client)
    app.dependency_overrides[get_llm_client] = lambda: pytest.fail("搜索不能读取模型")
    try:
        query = {"query": "  🌙needle%_比较 ", "nodeId": nodes[0], "regionId": left["id"]}
        response = await client.post(URL, json=query)
        assert response.status_code == 200, response.text
        scoped = response.json()
        assert not scoped["more"]
        assert {hit["nodeId"] for hit in scoped["items"]} == {nodes[0]}
        question = next(hit for hit in scoped["items"] if hit["role"] == "user")
        assert question["match"] == "🌙Needle%_比较"
        assert question["start"] == 70 and question["nodeCreatedAt"].endswith("Z")
        assert question["before"] == "海图" * 16 and question["after"] == "甲乙" * 28
        assert question["regionId"] == left["id"] and question["regionName"] == "甲"
        assert question["seq"] == 1 and not ({"content", "context", "requestId"} & question.keys())
        for wrong in (right["id"], "capsules"):
            assert (await client.post(URL, json={**query, "regionId": wrong})).status_code == 404
        one = (await client.post(URL, json={**query, "nodeId": nodes[2], "regionId": "capsules"})).json()
        assert {hit["nodeId"] for hit in one["items"]} == {nodes[2]}
        query.update(nodeId=None, regionId=None, limit=2)
        all_hits = []
        for _ in range(5):
            page = (await client.post(URL, json={**query, "offset": len(all_hits)})).json()
            assert 0 < len(page["items"]) <= 2
            all_hits.extend(page["items"])
            if not page["more"]:
                break
        assert not page["more"]
        assert len({hit["messageId"] for hit in all_hits}) == len(all_hits)
        assert {hit["nodeId"] for hit in all_hits} == set(nodes)
        assert {hit["regionName"] for hit in all_hits} == {"甲", "乙", None}
        assert not (await client.post(URL, json={"nodeId": None, "query": "Needle__"})).json()["items"]
    finally:
        if old is None:
            app.dependency_overrides.pop(get_llm_client, None)
        else:
            app.dependency_overrides[get_llm_client] = old
    assert (await client.delete("/api/v1/regions/" + left["id"])).is_success
    remaining = (await client.post(URL, json={"nodeId": None, "query": "Needle"})).json()["items"]
    assert {hit["nodeId"] for hit in remaining} == set(nodes[1:])
    assert (await client.post(URL, json={"nodeId": nodes[0], "regionId": left["id"], "query": "Needle"})).status_code == 404


@pytest.mark.parametrize("arg", [
    {"query": " "}, {"query": "\0"}, {"query": "长" * 121}, {"nodeId": ""}, {"offset": -1},
    {"limit": 0}, {"limit": 51}, {"limit": True}, {"region": "all"}, {"nodeId": "node"}, {"regionId": "capsules"},
])
async def test_reject_invalid_search(client, arg):
    response = await client.post(URL, json={"query": "字", "nodeId": None, **arg})
    assert response.status_code == 422


async def test_missing_scope_cannot_fall_back_to_global(client):
    assert (await client.post(URL, json={"query": "字"})).status_code == 422
