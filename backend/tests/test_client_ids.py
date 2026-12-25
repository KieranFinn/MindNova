"""界面点下去就先画出来，编号由它起，后台照着建。"""

import uuid

import pytest

from tests.http_helpers import ask, new_region


def new() -> str:
    return str(uuid.uuid4())


async def test_everything_the_screen_draws_first_keeps_the_id_it_was_drawn_with(client):
    region_id, root_id, child_id, peer_id, capsule_id = (new() for _ in range(5))
    region = (await client.post("/api/v1/regions", json={"id": region_id, "rootNodeId": root_id, "name": "梯度下降"})).json()
    assert (region["id"], region["rootNodeId"]) == (region_id, root_id)
    await ask(client, root_id, "步长怎么选")
    child = await client.post(f"/api/v1/nodes/{root_id}/children", json={"id": child_id, "title": "学习率"})
    peer = await client.post(f"/api/v1/regions/{region_id}/roots", json={"id": peer_id, "title": "牛顿法"})
    capsule = await client.post("/api/v1/capsules", json={"id": capsule_id, "title": "灵感"})
    assert [item.json()["id"] for item in (child, peer, capsule)] == [child_id, peer_id, capsule_id]
    assert {item["id"] for item in (await client.get(f"/api/v1/regions/{region_id}/nodes")).json()} == {root_id, child_id, peer_id}


async def test_an_abstraction_uses_the_ids_shown_in_the_preview(client):
    region = await new_region(client, "梯度下降")
    url = f"/api/v1/regions/{region['id']}"
    draft = (await client.post(f"{url}/abstract")).json()
    assert len(draft["nodeIds"]) == 1 + len(draft["siblings"])
    parent = (await client.post(f"{url}/abstract/apply", json={"draftId": draft["draftId"]})).json()
    titles = {item["id"]: item["title"] for item in (await client.get(f"{url}/nodes")).json()}
    assert parent["id"] == draft["nodeIds"][0]
    assert [titles[node_id] for node_id in draft["nodeIds"]] == [draft["parent"], *draft["siblings"]]


async def test_a_used_or_malformed_id_changes_nothing(client):
    region = await new_region(client, "区域")
    root = region["rootNodeId"]
    region_url = f"/api/v1/regions/{region['id']}"
    for url, body in (
        (f"/api/v1/nodes/{root}/children", {"title": "分支"}), (f"{region_url}/roots", {"title": "同级"}), ("/api/v1/capsules", {"title": "灵感"}),
    ):
        assert (await client.post(url, json={"id": root, **body})).status_code == 409
        for bad in ("abc", "../x", root.upper(), root + "\n"):
            assert (await client.post(url, json={"id": bad, **body})).status_code == 422
    for used in ({"id": region["id"]}, {"rootNodeId": root}):
        assert (await client.post("/api/v1/regions", json={"name": "又一个", **used})).status_code == 400
    assert len((await client.get("/api/v1/regions")).json()["regions"]) == 1
    assert len((await client.get(f"{region_url}/nodes")).json()) == 1
    assert (await client.get("/api/v1/capsules")).json() == []


@pytest.mark.parametrize("body", [{"name": "不给编号"}, {"name": "给空的", "id": None, "rootNodeId": None}])
async def test_without_an_id_the_engine_makes_one(client, body):
    region = (await client.post("/api/v1/regions", json=body)).json()
    assert uuid.UUID(region["id"]) != uuid.UUID(region["rootNodeId"])
