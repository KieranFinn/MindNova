"""R04–R06、R09：保留独立的知识联系，不改真实路径、分叉记忆或原话。"""

import uuid

import pytest
from sqlalchemy import text

from app.main import app
from infra.db import get_db
from tests.legacy_graph import legacy_graph_client as client
from tests.http_helpers import ask, new_region
from tests.test_relations_api import everything, find, root, training


def endpoint(region):
    return f"/api/v1/regions/{region['id']}/relations"


def rid():
    return str(uuid.uuid4())


async def execute(sql, **args):
    async for db in app.dependency_overrides[get_db]():
        await db.execute(text(sql), args)
        await db.commit()


async def payload(client, region, start, end, kind="hierarchy", **extras):
    preview = await find(client, region["id"], focusId=start, otherId=end)
    item, = preview["items"]
    return {
        "draftId": preview["draftId"], "proposalId": item["id"], "requestId": rid(),
        "kind": kind, "fromId": start, "toId": end, "reason": "用两种测量角度描述同一个实验",
        **extras,
    }


async def save(client, region, start, end, kind="hierarchy", status=200, **extras):
    req = await payload(client, region, start, end, kind, **extras)
    result = await client.post(endpoint(region), json=req)
    assert result.status_code == status, result.text
    return result.json()


async def remove(client, region, saved, status=200):
    response = await client.delete(
        f"{endpoint(region)}/{saved['id']}", params={"expectedVersion": saved["version"], "requestId": rid()},
    )
    assert response.status_code == status, response.text


async def steps(client, region):
    values = (await client.get(f"/api/v1/regions/{region['id']}/timeline")).json()
    assert not any(step["inferred"] for step in values)
    return [step for step in values if step["kind"].startswith("relation")]


async def test_r04_only_the_original_proof_can_be_kept(client):
    region, left, right, third = await training(client)
    path = endpoint(region)
    draft = await find(client, region["id"], focusId=left)
    item, = draft["items"]
    proof, = item["evidence"]["from"]
    body = {
        "draftId": draft["draftId"], "proposalId": item["id"], "requestId": rid(),
        "kind": "similar", "fromId": left, "toId": right, "reason": "都在分析损失曲线震荡",
    }
    for changed in ({"proposalId": "invented"}, {"toId": left}, {"fromId": third}, {"reason": " "},
                    {"kind": "candidate"}, {"evidence": {"from": [{**proof, "messageId": "fake"}]}}):
        response = await client.post(path, json=body | changed | {"requestId": rid()})
        assert response.status_code == 422, response.text
    await execute("UPDATE messages SET content = '改了原话' WHERE id = :key", key=proof["messageId"])
    stale = await client.post(path, json=body)
    assert stale.status_code == 409
    assert (await client.get(path)).json() == [] and await steps(client, region) == []


async def test_r04_keep_only_offsets_then_detect_changed_or_missing_evidence(client):
    region, left, right, _ = await training(client)
    path = endpoint(region)
    relation = await save(client, region, left, right)
    proof, = relation["evidence"]["from"]
    message = (await client.get(f"/api/v1/nodes/{left}/messages")).json()[0]
    assert message["content"][proof["start"]:proof["end"]].startswith("损失曲线")
    assert "😀" in proof["quote"]
    stores = await everything()
    assert "😀" not in str(stores["relation_evidence"] + stores["semantic_relations"] + stores["region_steps"])
    await ask(client, left, "再补充一轮")
    assert (await client.get(path)).json() == [relation]
    await execute("UPDATE messages SET content = '另一段文字' WHERE id = :key", key=proof["messageId"])
    review, = (await client.get(path)).json()
    assert review["status"] == "review" and review["version"] == 2
    assert not review["evidence"]["from"] and "😀" not in str(review)
    change = {"kind": "similar", "fromId": left, "toId": right, "reason": "说法一致", "expectedVersion": 2}
    assert (await client.patch(f"{path}/{relation['id']}", json={**change, "requestId": rid()})).status_code == 409
    current = await payload(client, region, left, right)
    fixed = await client.patch(f"{path}/{relation['id']}", json={**current, **change})
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["status"] == "active" and fixed.json()["version"] == 3
    assert [step["data"]["relation"]["status"] for step in await steps(client, region)] == ["active", "review", "active"]


async def test_r05_branch_and_other_relations_are_untouched(client):
    region = await new_region(client, "优化算法")
    top = region["rootNodeId"]
    fork = await ask(client, top, "一阶优化方法")
    body = {"title": "梯度下降", "forkMessageId": fork["id"]}
    child = (await client.post(f"/api/v1/nodes/{top}/children", json=body)).json()["id"]
    await ask(client, child, "梯度下降如何选择步长")
    before = await everything()
    assert not (await find(client, region["id"], focusId=top))["items"]
    saved = await save(client, region, top, child, "complement")
    other = await save(client, region, top, child)
    await remove(client, region, saved)
    assert (await client.get(endpoint(region))).json() == [other]
    after = await everything()
    for table in ("nodes", "links", "messages", "node_summaries", "knowledge_cards", "reports", "node_layouts"):
        assert before[table] == after[table]
    assert fork["id"] in str(after["links"])
    assert [step["kind"] for step in await steps(client, region)] == ["relation_save", "relation_save", "relation_remove"]


@pytest.mark.parametrize("kind", ["hierarchy", "component", "prerequisite"])
async def test_r06_detect_cycles_independently_and_report_the_path(client, kind):
    region, left, middle, right = await training(client)
    await save(client, region, left, middle, kind)
    await save(client, region, middle, right, kind)
    error = await save(client, region, right, left, kind, status=409)
    assert "录播客 → 学习率 → 小批量训练 → 录播客" in error["detail"]["message"]
    await save(client, region, right, left, "component" if kind != "component" else "prerequisite")
    for a, b in ((left, middle), (middle, right), (right, left)):
        await save(client, region, a, b, "complement")
    assert len(await steps(client, region)) == 6


async def test_r09_multiple_labels_need_distinct_reasons_and_conditions(client):
    region, a, b, _ = await training(client)
    for kind in ("causal", "contradiction", "analogy"):
        await save(client, region, a, b, kind, status=422)
    for kind in ("application", "prerequisite"):
        await save(client, region, a, b, kind)
    for start, end in ((a, b), (b, a)):
        await save(client, region, start, end, "causal", mechanism="步长改变激活范围", fromCondition="固定样本")
    start, end = sorted((a, b), reverse=True)
    result = await save(client, region, start, end, "contradiction", fromCondition="首轮", toCondition="末轮")
    assert (result["fromId"], result["fromCondition"], result["toId"], result["toCondition"]) == (end, "末轮", start, "首轮")
    await save(client, region, end, start, "contradiction", status=409, fromCondition="末轮", toCondition="首轮")
    assert {entry["kind"] for entry in (await client.get(endpoint(region))).json()} == {
        "application", "prerequisite", "causal", "contradiction",
    }


async def test_request_reuse_version_and_direction_are_checked(client):
    region, a, b, _ = await training(client)
    path = endpoint(region)
    body = await payload(client, region, a, b)
    result = await client.post(path, json=body)
    assert result.status_code == 200, result.text
    assert (await client.post(path, json=body)).json() == result.json()
    assert (await client.post(path, json={**body, "reason": "改了内容"})).status_code == 409
    target = f"{path}/{result.json()['id']}"
    revised = {"kind": "component", "fromId": b, "toId": a, "reason": "结构组成", "expectedVersion": 1, "requestId": rid()}
    changed = await client.patch(target, json=revised)
    assert changed.status_code == 200, changed.text
    assert changed.json()["evidence"]["from"] == result.json()["evidence"]["to"]
    assert (await client.patch(target, json={**revised, "requestId": rid()})).status_code == 409
    await remove(client, region, result.json(), status=409)
    assert len(await steps(client, region)) == 2


async def test_dismiss_only_this_evidence_and_restore_without_draft(client):
    region, left, right, _ = await training(client)
    path = endpoint(region) + "/dismissals"
    initial = await find(client, region["id"], focusId=left)
    item, = initial["items"]
    body = {"draftId": initial["draftId"], "proposalId": item["id"], "requestId": rid()}
    result = await client.post(path, json=body)
    assert result.status_code == 200, result.text
    assert (await client.post(path, json=body)).json() == result.json()
    await ask(client, left, "额外的轮次不影响这一处")
    assert not (await find(client, region["id"], focusId=right))["items"]
    assert not (await find(client, region["id"]))["items"]
    hidden, = (await client.get(path)).json()
    assert hidden["id"] == result.json()["dismissalId"]
    response = await client.delete(f"{path}/{hidden['id']}", params={"requestId": rid()})
    assert response.status_code == 200 and (await client.get(path)).json() == []
    assert (await find(client, region["id"], focusId=right))["total"] == 1
    assert await steps(client, region) == []


async def test_deleting_endpoints_cleans_relations_anchors_and_preferences(client):
    region, left, right, _ = await training(client)
    await save(client, region, left, right)
    path = endpoint(region)
    assert not (await find(client, region["id"], focusId=left))["items"]
    third = await root(client, region, "噪声", "损失曲线震荡是什么原因")
    preview = await find(client, region["id"], focusId=right)
    item, = preview["items"]
    assert item["toId"] == third
    req = {"draftId": preview["draftId"], "proposalId": item["id"], "requestId": rid()}
    assert (await client.post(path + "/dismissals", json=req)).status_code == 200
    response = await client.delete(f"/api/v1/nodes/{right}")
    assert response.status_code == 200, response.text
    tables = await everything()
    for table in ("semantic_relations", "relation_evidence", "relation_dismissals"):
        assert tables[table] == []
    assert len(await steps(client, region)) == 1
