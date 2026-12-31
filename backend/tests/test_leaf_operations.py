"""真实父子关系约束结构写入，包括旧窗口、自由区、虚节点和付费后的再次核对。"""

import asyncio

import pytest

from tests.http_helpers import new_region, run_sql
from tests.merge_helpers import call, everything, forbid, merge, new_id, nodes_of, preview, two
from tests.test_operations import hold

MAIN = {"point": None, "parent": None, "placement": "main"}
PARKED = {**MAIN, "placement": "independent"}
BLOCKED = {"code": "node_has_children", "message": "请先处理子节点，再操作当前节点。"}


async def test_structural_undo_rechecks_parent_but_ordinary_moves_and_new_children_still_work(client):
    area = await new_region(client)
    region, root = area["id"], area["rootNodeId"]
    paths = f"/regions/{region}/roots"
    parent = (await call(client, "POST", paths, title="新的上层"))["id"]
    other = (await call(client, "POST", paths, title="另一条思路"))["id"]
    node_path = f"/nodes/{parent}"
    nested = {**MAIN, "parent": root}

    async def shift(node, before, after, status=200):
        return await call(client, "PUT", f"/nodes/{node}/space", status, regionId=region,
                          before=before, after=after, expectedEntry=root)

    await shift(parent, MAIN, nested)
    child = (await call(client, "POST", node_path + "/children", title="普通分支"))["id"]
    await call(client, "PUT", f"/nodes/{child}/placement", placement="independent")
    before = await everything()
    # 拆分（也是上一步的撤销）、换上层、跨区摆放和删除，都不能影响已暂存的子节点。
    for after in (MAIN, {**MAIN, "parent": other}, {**PARKED, "parent": root}):
        assert (await shift(parent, nested, after, 409))["detail"] == BLOCKED
    for first, second in ((parent, other), (other, parent)):
        denied = await call(client, "PUT", f"/nodes/{first}/placement", 409, placement="independent", companionId=second)
        assert denied["detail"] == BLOCKED
    assert (await call(client, "DELETE", node_path, 400))["detail"] == BLOCKED["message"]
    assert await everything() == before

    await call(client, "PATCH", node_path, title="仍能改名")
    at = {**nested, "point": {"x": 5, "y": 3}}
    await shift(parent, nested, at)
    await shift(parent, at, nested)
    await shift(other, MAIN, {**MAIN, "parent": parent})
    nodes = await nodes_of(client, region)
    assert nodes[other]["depth"] == 2 and nodes[child]["placement"] == "independent"
    await call(client, "DELETE", f"/nodes/{child}")
    await shift(other, {**MAIN, "parent": parent}, MAIN)
    await shift(parent, nested, MAIN)
    assert (await nodes_of(client, region))[parent]["depth"] == 0


@pytest.mark.parametrize("park_parent", [True, False])
async def test_parked_leaf_detaches_and_can_be_put_back_without_moving_its_parent(client, park_parent):
    area = await new_region(client)
    region, root = area["id"], area["rootNodeId"]
    leaf = (await call(client, "POST", f"/regions/{region}/roots", title="归属节点"))["id"]
    other = (await call(client, "POST", f"/regions/{region}/roots", title="别的思路"))["id"]
    await call(client, "PUT", f"/nodes/{leaf}/space", regionId=region, before=MAIN, after={**MAIN, "parent": root},
               expectedEntry=root)
    if park_parent:
        # 模拟早期版本中已将父节点和子树暂存到自由区。
        await run_sql("INSERT INTO node_placements (node_id, region_id) VALUES (:n, :r)", n=root, r=region)
    else:
        await call(client, "PUT", f"/nodes/{leaf}/placement", placement="independent")
    alone = MAIN if park_parent else PARKED
    nested = {**alone, "parent": root}
    for before, after in ((nested, alone), (alone, nested)):
        await call(client, "PUT", f"/nodes/{leaf}/space", regionId=region, before=before, after=after, expectedEntry=root)
        nodes = await nodes_of(client, region)
        assert nodes[leaf]["parentId"] == after["parent"] and nodes[leaf]["placement"] == alone["placement"]
        assert nodes[root]["placement"] == ("independent" if park_parent else "main")
        if after == alone:
            wrong, target = (other, root) if park_parent else (leaf, other)
            await call(client, "PUT", f"/nodes/{wrong}/space", 409, regionId=region, before=alone,
                       after={**alone, "parent": target}, expectedEntry=root)
    old, new = (PARKED, MAIN) if park_parent else (MAIN, PARKED)
    denied = await call(client, "PUT", f"/nodes/{root}/space", 409, regionId=region, before=old, after=new)
    assert denied["detail"] == BLOCKED
    await call(client, "DELETE", f"/regions/{region}")


async def test_virtual_children_alone_still_prevent_moving_deleting_or_abstracting_the_parent(client):
    area = await new_region(client, "梯度下降")
    region, root = area["id"], area["rootNodeId"]
    path = f"/regions/{region}/abstract"
    draft = await call(client, "POST", path)
    parent = (await call(client, "POST", path + "/apply", draftId=draft["draftId"]))["id"]
    await call(client, "DELETE", f"/nodes/{root}")
    children = [n for n in (await nodes_of(client, region)).values() if n["parentId"] == parent]
    assert children and all(n["virtual"] for n in children)
    await call(client, "POST", f"/regions/{region}/roots", title="另一个起点")
    forbid("不应发送归纳请求")
    before = await everything()
    assert (await call(client, "POST", path, 409))["detail"] == BLOCKED
    assert (await call(client, "PUT", f"/nodes/{parent}/placement", 409, placement="independent"))["detail"] == BLOCKED
    assert (await call(client, "DELETE", f"/nodes/{parent}", 400))["detail"] == BLOCKED["message"]
    assert await everything() == before


async def test_merge_and_extension_require_two_leaves_even_if_preview_was_valid(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    await call(client, "POST", f"/nodes/{a}/children", title="后来加的分支")
    forbid("任一来源已成为父节点，不能开始模型提炼或融合")
    before = await everything()
    for source, target in ((a, b), (b, a)):
        assert (await preview(client, region, source, target, 409, mode="model"))["detail"] == BLOCKED
        answer = (await call(client, "GET", f"/nodes/{target}/messages"))[1]
        denied = await call(client, "POST", f"/regions/{region}/extensions", 409, sourceId=source,
                            targetId=target, forkMessageId=answer["id"], title="延伸")
        assert denied["detail"] == BLOCKED
    denied = await call(client, "POST", f"/regions/{region}/merges/apply", 409, id=new_id(), nodeId=new_id(),
                        draftId=draft["draftId"], selectedIds=["a1", "b1"])
    assert denied["detail"] == BLOCKED
    assert await everything() == before


async def test_dissolve_unlocks_legacy_parent_and_child_without_changing_their_structure(client):
    region, a, b = await two(client, roots=True)
    made = await merge(client, region, a, b)
    # 模拟旧版允许父子节点相互融合后的数据库。
    await run_sql("UPDATE nodes SET parent_id=:a, depth=1 WHERE id=:b", a=a, b=b)
    await run_sql("INSERT INTO links (region_id, source_id, target_id, kind) VALUES (:r, :a, :b, 'lift')", r=region, a=a, b=b)
    frozen = await nodes_of(client, region)
    assert frozen[a]["lockedBy"] == frozen[b]["lockedBy"] == made["id"]
    await call(client, "POST", f"/regions/{region}/merges/{made['id']}/dissolve")
    now = await nodes_of(client, region)
    assert now[a] == {**frozen[a], "lockedBy": None} and now[b] == {**frozen[b], "lockedBy": None}
    assert now[b]["parentId"] == a
    assert (await call(client, "DELETE", f"/nodes/{a}", 400))["detail"] == BLOCKED["message"]


async def test_new_branch_during_merge_prevents_freezing_sources_or_saving_partial_results(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    model = hold()
    task = asyncio.create_task(call(client, "POST", f"/regions/{region}/merges/apply", 409,
                               id=new_id(), nodeId=new_id(), draftId=draft["draftId"], selectedIds=["a1", "b1"]))
    try:
        await asyncio.wait_for(model.asked.wait(), 5)
        await call(client, "POST", f"/nodes/{b}/children", title="另一个窗口分支")
        before = await everything()
    finally:
        model.go.set()
        result = await asyncio.wait_for(task, 5)
    assert result["detail"] == BLOCKED and model.calls == 1
    assert await everything() == before
