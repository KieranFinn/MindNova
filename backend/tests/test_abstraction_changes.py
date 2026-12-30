"""两个窗口对同一区域操作时，预览使用同一份问答，采用只接受仍有效的输入。"""

import asyncio
from dataclasses import replace

import pytest

from app import deps
from app.main import app
from infra.db import get_db
from infra.repositories import MessageRepository
from tests.http_helpers import ask, new_region
from tests.merge_helpers import call, everything, forbid, merge, new_id, nodes_of, watch
from tests.test_operations import hold


async def scope(client, region):
    return [
        {key: node[key] for key in ("id", "title", "rounds")}
        for node in (await nodes_of(client, region)).values() if not node["parentId"]
    ]


async def changed(client, path, **body):
    rejected = await call(client, "POST", path, 409, **body)
    assert rejected["detail"]["code"] == "roots_changed", rejected


async def test_missing_extra_renamed_duplicate_or_newly_answered_root_never_reaches_model(client):
    area = await new_region(client, "梯度下降")
    region, first = area["id"], area["rootNodeId"]
    url = f"/regions/{region}"
    stale = await scope(client, region)
    peer = await call(client, "POST", url + "/roots", title="牛顿法")
    await ask(client, peer["id"], "另一个窗口刚记下的内容")
    current = await scope(client, region)
    assert current[1]["rounds"] == 1
    before = await everything()
    forbid("不能把另一个窗口新增、重命名或补充了问答的起点发给模型")
    for roots in (
        [], stale, current * 2, [current[0], current[0]], [*current, {"id": new_id(), "title": "已删"}],
        [current[0], dict(current[1], title="旧标题")], [current[0], dict(current[1], rounds=0)],
    ):
        await changed(client, url + "/abstract", expectedRoots=roots)
    for invalid in (-1, "1", False, 1.5):
        await call(client, "POST", url + "/abstract", 422, expectedRoots=[{"id": first, "title": "梯度下降", "rounds": invalid}])
    assert await everything() == before


async def test_equal_scope_can_reorder_but_changing_a_request_cannot_reuse_its_number(client):
    area = await new_region(client, "梯度下降")
    region = area["id"]
    url = f"/regions/{region}"
    await call(client, "POST", url + "/roots", title="牛顿法")
    roots = await scope(client, region)
    del roots[0]["rounds"]  # 老界面允许只给编号和标题。
    model = watch()
    number = new_id()
    draft = await call(client, "POST", url + "/abstract", expectedRoots=roots[::-1], requestId=number)
    assert draft["parent"] == "优化方法" and draft["siblings"] == draft["siblingQuestions"] == []
    assert await call(client, "POST", url + "/abstract", expectedRoots=roots, requestId=number) == draft
    conflict = await call(client, "POST", url + "/abstract", 409, expectedRoots=roots[:1], requestId=number)
    assert conflict["detail"]["code"] == "request_reused"
    assert len(model.seen) == 1


async def test_preview_questions_match_the_saved_virtual_nodes_and_client_cannot_replace_them(client):
    area = await new_region(client, "梯度下降")
    region = area["id"]
    url = f"/regions/{region}/abstract"
    model = watch()
    draft = await call(client, "POST", url, expectedRoots=await scope(client, region))
    assert len(draft["siblings"]) == len(draft["siblingQuestions"]) == 2
    await call(client, "POST", url + "/apply", draftId=draft["draftId"], siblingQuestions=["替换了的问题"])
    nodes = await nodes_of(client, region)
    for i, sibling in enumerate(draft["nodeIds"][1:]):
        node = nodes[sibling]
        assert node["virtual"] and node["title"] == draft["siblings"][i]
        assert node["suggestedQuestion"] == draft["siblingQuestions"][i] != "替换了的问题"
    assert len(model.seen) == 1


async def test_frozen_roots_block_preview_and_apply_until_the_merge_dissolves(client):
    area = await new_region(client, "训练方法")
    region, root = area["id"], area["rootNodeId"]
    url = f"/regions/{region}"
    await ask(client, root, "训练开始")
    a = (await call(client, "POST", url + "/roots", title="学习率"))["id"]
    b = (await call(client, "POST", url + "/roots", title="小批量"))["id"]
    await ask(client, a, "步长太大会来回震荡吗")
    await ask(client, b, "样本太少梯度噪声会变大吗")
    old = await call(client, "POST", url + "/abstract")
    made = await merge(client, region, a, b)
    frozen = await nodes_of(client, region)
    assert {key for key, n in frozen.items() if n["lockedBy"]} == {a, b}
    assert all(frozen[key]["parentId"] is None for key in (a, b))
    forbid("有冻结起点时不应调用抽象模型")
    before = await everything()
    for path, body in (("/abstract", {}), ("/abstract/apply", {"draftId": old["draftId"]})):
        blocked = await call(client, "POST", url + path, 409, **body)
        assert "融合" in str(blocked["detail"]) and "消解" in str(blocked["detail"])
    assert await everything() == before
    await call(client, "POST", url + f"/merges/{made['id']}/dissolve")
    await changed(client, url + "/abstract/apply", draftId=old["draftId"])
    watch()
    new = await call(client, "POST", url + "/abstract")
    await call(client, "POST", url + "/abstract/apply", draftId=new["draftId"])
    saved = await nodes_of(client, region)
    assert all(saved[key]["depth"] == frozen[key]["depth"] + 1 for key in (a, b))


@pytest.mark.parametrize("change", ["branch", "rename", "delete", "question", "answer", "interrupted"])
async def test_stale_input_is_rechecked_without_relying_on_activity_time_or_round_count(client, change):
    area = await new_region(client, "梯度下降")
    region, root = area["id"], area["rootNodeId"]
    url = f"/regions/{region}/abstract"
    answer = await ask(client, root, "原问题")
    peer = (await call(client, "POST", f"/regions/{region}/roots", title="步长"))["id"]
    draft = await call(client, "POST", url)
    if change == "branch":
        await call(client, "POST", f"/nodes/{peer}/children", title="新后代")
    elif change == "rename":
        await call(client, "PATCH", f"/nodes/{peer}", title="新起点名")
    elif change == "delete":
        await call(client, "DELETE", f"/nodes/{peer}")
    elif change == "interrupted":
        await client.post(f"/api/v1/nodes/{root}/messages?stream=v2", json={"content": "[模拟中断] 新问题"})
    else:
        # 模拟恢复本地备份时，编号、轮数和活动时间未变，但内容已不同。
        async for session in app.dependency_overrides[get_db]():
            repo = MessageRepository(session)
            turn = await repo.get_by_request(root, answer["requestId"])
            item = turn[0] if change == "question" else turn[1]
            await repo.update(replace(item, content="不同的内容"))
            await session.commit()
    before = await everything()
    forbid("采用旧预览不能重跑模型")
    if change == "branch":
        for path, body in ((url, {}), (url + "/apply", {"draftId": draft["draftId"]})):
            denied = await call(client, "POST", path, 409, **body)
            assert denied["detail"]["code"] == "node_has_children"
    else:
        await changed(client, url + "/apply", draftId=draft["draftId"])
    assert await everything() == before


async def test_coordinates_are_not_abstract_inputs(client):
    area = await new_region(client, "梯度下降")
    root, region = area["rootNodeId"], area["id"]
    url = f"/regions/{region}"
    await ask(client, root, "原问题")
    model = watch()
    draft = await call(client, "POST", url + "/abstract")
    assert len(model.seen) == 1
    await call(client, "PUT", url + "/layout", positions=[{"nodeId": root, "x": 1, "y": 2}])
    forbid("采用时不得再次调用模型")
    await call(client, "POST", url + "/abstract/apply", draftId=draft["draftId"])
    assert (await nodes_of(client, region))[root]["rounds"] == 1
    assert (await call(client, "GET", url + "/layout"))["positions"] == [{"nodeId": root, "x": 1, "y": 2}]


async def test_busy_peer_blocks_preview_and_apply_then_arriving_answer_invalidates_old_draft(client):
    area = await new_region(client, "梯度下降")
    url = "/regions/" + area["id"]
    peer = await call(client, "POST", url + "/roots", title="牛顿法")
    draft = await call(client, "POST", url + "/abstract")
    model = hold()
    pending = asyncio.create_task(ask(client, peer["id"], "另一个起点正在生成"))
    try:
        await asyncio.wait_for(model.asked.wait(), timeout=5)
        forbid("有正在回答的起点时不调用抽象模型")
        await changed(client, url + "/abstract")
        await changed(client, url + "/abstract/apply", draftId=draft["draftId"])
    finally:
        model.go.set()
        await asyncio.wait_for(pending, timeout=5)
    await changed(client, url + "/abstract/apply", draftId=draft["draftId"])
    assert len(await nodes_of(client, area["id"])) == 2


async def test_generation_finishing_after_a_concurrent_edit_is_charged_once_and_never_shown_as_current(client):
    area = await new_region(client, "梯度下降")
    region = area["id"]
    url = f"/regions/{region}/abstract"
    body = {"expectedRoots": await scope(client, region), "requestId": new_id()}
    model = hold()
    pending = asyncio.create_task(client.post("/api/v1" + url, json=body))
    try:
        await asyncio.wait_for(model.asked.wait(), timeout=5)
        await call(client, "POST", f"/regions/{region}/roots", title="新方向")
    finally:
        model.go.set()
        response = await asyncio.wait_for(pending, timeout=5)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "roots_changed"
    op = await call(client, "GET", "/operations/" + body["requestId"])
    assert op["state"] == "committed"
    await changed(client, url, **body)
    await changed(client, url + "/apply", draftId=op["resultId"])
    assert model.calls == 1


async def test_expired_apply_reports_a_clear_error_without_regeneration(client, monkeypatch):
    now = [10.0]
    monkeypatch.setattr(deps.abstraction_drafts, "clock", lambda: now[0])
    area = await new_region(client, "梯度下降")
    url = "/regions/" + area["id"] + "/abstract"
    draft = await call(client, "POST", url)
    before = await everything()
    now[0] += 901
    forbid("过期的预览不应自动重新调用模型")
    stale = await call(client, "POST", url + "/apply", 409, draftId=draft["draftId"])
    assert stale["detail"]["code"] == "preview_expired" and "再次调用" in stale["detail"]["message"]
    assert await everything() == before


async def test_region_removed_during_preview_does_not_leave_late_model_results_in_memory(client):
    area = await new_region(client, "梯度下降")
    region = area["id"]
    model = hold()
    pending = asyncio.create_task(client.post(f"/api/v1/regions/{region}/abstract"))
    try:
        await asyncio.wait_for(model.asked.wait(), timeout=5)
        await call(client, "DELETE", f"/regions/{region}")
    finally:
        model.go.set()
        response = await asyncio.wait_for(pending, timeout=5)
    assert response.status_code == 404
    assert all(item.region_id != region for item in deps.abstraction_drafts.kept.values())
    assert not (await call(client, "GET", "/regions"))["regions"]


async def test_stopping_analysis_leaves_no_draft_and_does_not_touch_the_region(client):
    region = (await new_region(client, "梯度下降"))["id"]
    number = new_id()
    before = await everything()
    model = hold()
    pending = asyncio.create_task(client.post(f"/api/v1/regions/{region}/abstract", json={"requestId": number}))
    try:
        await asyncio.wait_for(model.asked.wait(), timeout=5)
        stopped = await call(client, "POST", f"/operations/{number}/cancel")
    finally:
        model.go.set()
        response = await asyncio.wait_for(pending, timeout=5)
    assert model.closed and model.calls == 1 and stopped["state"] == "cancelled"
    assert response.status_code == 409 and response.json()["detail"]["code"] == "operation_cancelled"
    assert all(item.region_id != region for item in deps.abstraction_drafts.kept.values())
    assert await everything() == before
