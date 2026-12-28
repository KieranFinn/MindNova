"""C01 只有真实的收纳能撤回。一个旧窗口不能把新的收纳拉走。"""

import asyncio
from uuid import uuid4

import pytest
from sqlalchemy import text

from app.main import app
from infra.db import get_db
from infra.repositories.structure import NodeRepository
from tests.bigbang_helpers import report_consent, report_pair, saved_report
from tests.http_helpers import ask, new_region
from tests.merge_helpers import everything
from tests.test_capsules import URL, new_capsule, titles
from tests.test_history import kinds, steps_of


async def store(client, region=None):
    region = region or await new_region(client, "梯度下降")
    n = (await new_capsule(client, "提问"))["id"]
    answer = await ask(client, n, "仅胶囊中可见的记号")
    node = await adopt(client, region, n)
    return region, node, answer


async def adopt(client, region, n):
    response = await client.post(f"{URL}/{n}/adopt", json={"regionId": region["id"], "x": 400, "y": -80})
    assert response.status_code == 200, response.text
    node = response.json()
    assert node.get("adoptionVersion"), "收纳应携带有效版本"
    return node


async def withdraw(client, node, **change):
    body = {"expectedVersion": node["adoptionVersion"], "requestId": str(uuid4()), **change}
    return await client.post(f"/api/v1/nodes/{node['id']}/return-to-capsules", json=body)


async def sql(statement, **values):
    async for session in app.dependency_overrides[get_db]():
        await session.execute(text(statement), values)
        await session.commit()


async def test_c01_return_preserves_conversation_and_closes_access_to_old_replay(client):
    region, node, answer = await store(client)
    r, n = region["id"], node["id"]
    path = f"/api/v1/nodes/{n}"
    await client.put(f"{path}/placement", json={"placement": "independent"})
    nodes = (await client.get(f"/api/v1/regions/{r}/nodes")).json()
    assert nodes[1]["adoptionVersion"] == node["adoptionVersion"]
    before = (await client.get(f"{path}/messages")).json()
    assert (await client.get(f"{path}/messages?regionId={r}")).json() == before
    req = str(uuid4())
    done = await withdraw(client, node, requestId=req)
    assert done.status_code == 200, done.text
    assert done.json()["id"] == n and done.json()["placement"] == "main"
    assert done.json()["rounds"] == 1
    repeated = await withdraw(client, node, requestId=req)
    assert repeated.status_code == 200 and repeated.json()["rounds"] == 1
    assert await titles(client) == ["提问"]
    assert (await client.get(f"{path}/messages")).json() == before
    assert (await client.get(f"{path}/messages?regionId={r}")).status_code == 404
    assert (await client.get(f"/api/v1/regions/{r}/layout")).json()["positions"] == []
    timeline = await steps_of(client, r)
    assert kinds(timeline) == ["start", "capsule", "placement", "capsule_return"]
    assert all(not step["inferred"] for step in timeline)
    assert timeline[-1]["data"]["rootNodeId"] == region["rootNodeId"]
    assert timeline[1]["texts"] == [] and "仅胶囊中" not in str(timeline)
    assert timeline[1]["data"]["asked"] == [] and answer["id"] not in str(timeline)
    second = await new_region(client, "新区域")
    again = await adopt(client, second, n)
    assert again["adoptionVersion"] != node["adoptionVersion"]
    assert (await withdraw(client, node)).status_code == 409
    assert (await client.get(f"{path}/messages?regionId={r}")).status_code == 404
    assert (await client.get(f"{path}/messages?regionId={second['id']}")).json()[1]["id"] == answer["id"]


@pytest.mark.parametrize("change", ["lost", "inferred", "context", "child", "knowledge", "question", "report", "last"])
async def test_c01_unproven_or_no_longer_independent_cannot_move(client, change):
    if change == "report":
        # 收纳之后不在胶囊里追问，确保拒绝撤回仅因报告已引用它。
        region = await new_region(client)
        capsule = (await new_capsule(client, "串联"))["id"]
        ids = await report_pair(client, capsule, region["rootNodeId"])
        node = await adopt(client, region, capsule)
        report = await saved_report(client, region["id"], await report_consent(client, region["id"], ids))
        assert report["content"]["insight"]["source_ids"] == ids
    else:
        region, node, answer = await store(client)
    r, n = region["id"], node["id"]
    url = f"/api/v1/nodes/{n}"
    if change == "lost":
        await sql("DELETE FROM region_steps WHERE kind='capsule'")
    elif change == "inferred":
        await sql("UPDATE region_steps SET inferred=1 WHERE kind='capsule'")
    elif change == "context":
        await sql("UPDATE messages SET content='改过' WHERE id=:id", id=answer["id"])
    elif change == "child":
        assert (await client.post(f"{url}/children", json={"title": "分支"})).status_code == 200
    elif change == "knowledge":
        assert (await client.post(f"{url}/knowledge", json={"messageId": answer["id"]})).status_code == 200
    elif change == "question":
        await ask(client, n, "新问题")
    elif change == "last":
        assert (await client.delete(f"/api/v1/nodes/{region['rootNodeId']}")).status_code == 200
    before = await everything()
    refused = await withdraw(client, node)
    assert refused.status_code == 409, refused.text
    assert await everything() == before and await titles(client) == []


async def test_c01_default_root_hand_off_and_queue_capacity_are_atomic(client):
    region, first, _ = await store(client)
    _, second, _ = await store(client, region)
    r = region["id"]
    await client.delete(f"/api/v1/nodes/{region['rootNodeId']}")
    assert (await client.get(f"/api/v1/regions/{r}")).json()["rootNodeId"] == first["id"]
    for i in range(19):
        await new_capsule(client, f"暂存{i}")
    work = await asyncio.gather(withdraw(client, first), withdraw(client, second))
    assert sorted(response.status_code for response in work) == [200, 409]
    winner = next(response.json()["id"] for response in work if response.status_code == 200)
    remaining = second if first["id"] == winner else first
    assert len(await titles(client)) == 20
    assert (await client.get(f"/api/v1/regions/{r}")).json()["rootNodeId"] == remaining["id"]
    third = await client.post(f"/api/v1/regions/{r}/roots", json={"title": "另一起点"})
    assert third.status_code == 200
    before = await everything()
    refused = await withdraw(client, remaining)
    assert refused.status_code == 409 and "独立区" in refused.text
    assert await everything() == before
    assert (await withdraw(client, third.json() | {"adoptionVersion": 2})).status_code == 409


async def test_c01_staying_aside_is_not_temporary(client):
    region, node, _ = await store(client)
    await client.put(f"/api/v1/nodes/{node['id']}/placement", json={"placement": "independent"})
    for i in range(21):
        await new_capsule(client, f"新想法{i}")
    assert len(await titles(client)) == 20
    present = (await client.get(f"/api/v1/regions/{region['id']}/nodes")).json()
    assert present[1]["id"] == node["id"] and present[1]["placement"] == "independent"


async def test_c01_reuse_in_same_region_does_not_reopen_previous_frames(client):
    region, node, _ = await store(client)
    assert (await withdraw(client, node)).status_code == 200
    await ask(client, node["id"], "只和第二次收纳有关")
    again = await adopt(client, region, node["id"])
    steps = await steps_of(client, region["id"])
    assert kinds(steps) == ["start", "capsule", "capsule_return", "capsule"]
    assert not steps[1]["texts"] and not steps[1]["data"]["asked"]
    assert steps[1]["data"]["withdrawnRounds"] == 1
    assert len(steps[-1]["texts"]) == 2 and len(steps[-1]["data"]["asked"]) == 2
    assert (await withdraw(client, node)).status_code == 409
    assert (await withdraw(client, again)).status_code == 200
    assert all(not step["texts"] for step in await steps_of(client, region["id"]))


@pytest.mark.parametrize("source", ["diagram", "relation"])
async def test_c01_persisted_sources_block_return_even_when_no_step_was_recorded(client, source):
    region, node, _ = await store(client)
    ids = dict(n=node["id"], r=region["id"], other=region["rootNodeId"])
    if source == "diagram":
        await sql("""INSERT INTO diagrams(id,node_id,region_id,schema_version,template,spec,source_refs,created_at)
              VALUES ('d',:n,:r,1,'flow','{}','[]',CURRENT_TIMESTAMP)""", **ids)
    else:
        await sql("""INSERT INTO semantic_relations(id,region_id,from_id,to_id,kind,reason,method,status,version,
              created_at,from_condition,to_condition,mechanism)
              VALUES ('edge',:r,:other,:n,'related','联系','manual','active',1,CURRENT_TIMESTAMP,'','','')""", **ids)
    before = await everything()
    assert (await withdraw(client, node)).status_code == 409
    assert await everything() == before


async def test_c01_failure_rolls_back_history_layout_references_and_adoption(client, monkeypatch):
    region, node, _ = await store(client)
    await sql("""INSERT INTO relation_dismissals(id,region_id,from_id,to_id,evidence_revision,created_at,refs)
              VALUES ('skip',:r,:n,:other,'v',CURRENT_TIMESTAMP,'[]')""",
              r=region["id"], n=node["id"], other=region["rootNodeId"])
    before = await everything()

    async def fail_move(*args):
        raise ValueError("模拟写入失败")

    with monkeypatch.context() as patch:
        patch.setattr(NodeRepository, "move", fail_move)
        failed = await withdraw(client, node)
        assert failed.status_code == 422 and "模拟写入失败" in failed.text
    assert await everything() == before
    assert (await withdraw(client, node)).status_code == 200
    assert not (await everything())["relation_dismissals"]
