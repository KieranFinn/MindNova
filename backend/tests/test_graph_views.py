"""R07、H01、H06、S02：只改展示，撤下语义边和删除真实节点时同步清理。"""
import uuid

from tests.legacy_graph import legacy_graph_client as client
from tests.http_helpers import new_region
from tests.test_relations_api import everything, root, training


def change(version=0, **attrs):
    return {"expectedVersion": version, "requestId": str(uuid.uuid4()), **attrs}


def path(r, view="hierarchy"):
    return f"/api/v1/regions/{r['id']}/views/{view}"


async def test_view_move_tidy_undo_and_foreign_node(client):
    r = await new_region(client)
    other = await new_region(client)
    pos = {"nodeId": r["rootNodeId"], "x": 0, "y": -32}
    body = change(positions=[pos])
    before = await everything()
    get = await client.get(path(r))
    assert get.status_code == 200 and get.json()["positions"] == []
    assert await everything() == before
    saved = await client.put(path(r), json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["positions"] == [pos]
    again = await client.put(path(r), json=body)
    assert again.json() == saved.json()
    assert (await client.put(path(r), json=change(positions=[pos]))).status_code == 409
    assert (await client.put(path(r), json=body | {"positions": []})).status_code == 422
    changed = body | {"positions": [pos | {"x": 24}]}
    assert (await client.put(path(r), json=changed)).status_code == 409
    assert (await client.put(path(other), json=change(positions=[pos]))).status_code == 422
    assert (await client.get(path(r, "network"))).json()["positions"] == []
    cleared = await client.delete(path(r), params=change(1))
    assert cleared.status_code == 200 and cleared.json()["positions"] == []
    after = await everything()
    for key in ("nodes", "node_layouts", "links", "regions", "reports", "messages"):
        assert after[key] == before[key]
    steps = (await client.get(f"/api/v1/regions/{r['id']}/timeline")).json()
    assert [step["kind"] for step in steps] == ["start", "view_move", "view_tidy"]
    assert not any(step["inferred"] for step in steps)


async def test_groups_do_not_grant_access_and_clean_up_with_region(client):
    r = await new_region(client, "速度")
    second = await root(client, r, "时间")
    other = await new_region(client)
    foreign = other["rootNodeId"]
    group = {"id": str(uuid.uuid4()), "name": "平均速度", "members": [r["rootNodeId"], second]}
    before = await everything()
    for bad in [[second, foreign], [group["id"], second], [second, second], [second]]:
        response = await client.put(path(r), json=change(groups=[group | {"members": bad}]))
        assert response.status_code == 422, response.text
    assert await everything() == before
    result = await client.put(path(r), json=change(groups=[group]))
    assert result.status_code == 200, result.text
    assert result.json()["groups"][0]["members"] == group["members"]
    assert (await everything())["links"] == before["links"]
    assert (await client.delete(f"/api/v1/nodes/{second}")).is_success
    assert not (await client.get(path(r))).json()["groups"]
    assert (await client.delete(f"/api/v1/regions/{r['id']}")).is_success
    assert not (await everything())["graph_views"]


async def test_h06_tree_preview_rechecks_scope_and_excludes_everything_but_hierarchy(client):
    from tests.test_semantic_api import remove, save
    r, a, b, c = await training(client)
    kept = await save(client, r, a, b)
    await save(client, r, b, c, "prerequisite")
    url = path(r)
    before = await everything()
    preview = (await client.post(url + "/preview", json={})).json()
    assert preview["primaryEdges"][0]["id"] == kept["id"] and len(preview["primaryEdges"]) == 1
    assert sorted(preview["roots"]) == sorted([a, c, r["rootNodeId"]])
    assert await everything() == before
    automatic = await client.post(url + "/apply", json=change(draftId=preview["draftId"]))
    assert automatic.status_code == 200, automatic.text
    assert automatic.json()["primary"] == preview["primaryEdges"]
    frozen = (await client.post(url + "/preview", json={"pinnedParents": {b: None}})).json()
    assert frozen["primaryEdges"] == []
    await root(client, r, "新增起点")
    stale = await client.post(url + "/apply", json=change(1, draftId=frozen["draftId"]))
    assert stale.status_code == 409
    assert (await client.put(path(r, "network"), json=change(template="study"))).status_code == 422
    assert (await client.get(url)).json() == automatic.json()
    await remove(client, r, kept)
    assert not (await client.get(url)).json()["primary"]
    assert (await everything())["node_layouts"] == before["node_layouts"]


async def test_r09_opposite_labels_and_cooccurrence_never_create_parent_edges(client):
    from tests.test_semantic_api import endpoint, save

    r = await new_region(client, "优化实验")
    method = await root(client, r, "优化步骤", "先把训练样本标准化，再用梯度下降更新训练权重。")
    task = await root(client, r, "训练样本标准化", "训练样本标准化的参数由梯度下降更新，便于后续优化步骤。")
    x = await root(client, r, "日志量", "周五的实验记录里，日志条数和散热风扇转速同时变高。")
    y = await root(client, r, "风扇", "实验记录里的散热风扇转速和日志条数在周五都上升了。")
    await save(client, r, method, task, "application")
    await save(client, r, task, method, "prerequisite")
    await save(client, r, x, y, "causal", status=422)
    links = (await client.get(endpoint(r))).json()
    assert {(row["fromId"], row["toId"], row["kind"]) for row in links} == {
        (method, task, "application"), (task, method, "prerequisite"),
    }
    # 即使手动录入带条件、机制的因果关系，分类树也不能擅自拿它当父边。
    await save(client, r, method, task, "causal", mechanism="参数更新改变标准化结果", fromCondition="固定训练样本")
    preview = (await client.post(path(r) + "/preview", json={})).json()
    assert preview["primaryEdges"] == []
    assert set(preview["roots"]) == {r["rootNodeId"], method, task, x, y}
