"""图谱独立区只改变位置。新增胶囊不影响这里的节点或其他胶囊。"""

import app.deps as deps  # noqa: F401
from app.main import app
from infra.db import get_db, init_db
from infra.repositories import LayoutRepository, NodeRepository
from sqlalchemy import text
from tests.http_helpers import ask, new_region
from tests.merge_helpers import call, everything, forbid, merge, nodes_of, two, watch


async def place(client, node: str, where: str, status: int = 200) -> dict:
    return await call(client, "PUT", f"/nodes/{node}/placement", status, placement=where)


async def kinds(client, region: str) -> list[str]:
    return [step["kind"] for step in await call(client, "GET", f"/regions/{region}/timeline")]


async def test_only_the_place_changes(client):
    region, a, b = await two(client)
    made = await merge(client, region, a, b)
    child = await call(client, "POST", f"/nodes/{a}/children", 409, title="只能看的分不出去")
    assert "只能看" in child["detail"]
    before, nodes = await everything(), await nodes_of(client, region)
    forbid("挪个地方不许调模型")
    moved = await place(client, a, "independent")
    assert moved["placement"] == "independent" and moved["lockedBy"] == made["id"]  # 只能看的来源照样能挪
    after, now = await everything(), await nodes_of(client, region)
    changed = {name for name in after if after[name] != before[name]}
    assert changed == {"node_placements", "region_steps"}
    assert {key: node["placement"] for key, node in now.items() if node["placement"] != "main"} == {a: "independent"}
    assert {key: {**node, "placement": "main"} for key, node in now.items()} == nodes
    step = (await call(client, "GET", f"/regions/{region}/timeline"))[-1]
    assert (step["kind"], step["nodeId"], step["data"], step["inferred"]) == ("placement", a, {"to": "independent"}, False)

    count = len(await kinds(client, region))
    await place(client, a, "independent")  # 再点一次，什么都不发生
    assert len(await kinds(client, region)) == count
    await place(client, a, "main")
    assert (await everything())["node_placements"] == [] and (await kinds(client, region))[-1] == "placement"


async def test_what_can_not_be_put_aside(client):
    region = await new_region(client, "梯度下降")
    watch({"ABSTRACTION_JSON": {"parent": "优化方法", "reason": "都求极值。", "siblings": [{"title": "牛顿法", "question": "会发散吗？"}]}})
    draft = await call(client, "POST", f"/regions/{region['id']}/abstract")
    await call(client, "POST", f"/regions/{region['id']}/abstract/apply", draftId=draft["draftId"])
    virtual = next(node["id"] for node in (await nodes_of(client, region["id"])).values() if node["virtual"])
    await place(client, virtual, "independent", 409)
    capsule = await call(client, "POST", "/capsules", title="灵感")
    await place(client, capsule["id"], "independent", 409)
    await place(client, "没有", "independent", 404)
    await place(client, region["rootNodeId"], "别处", 422)
    before = await everything()
    for key in (virtual, capsule["id"]):
        await call(client, "PUT", f"/nodes/{region['rootNodeId']}/placement", 409,
                   placement="independent", companionId=key)
    assert await everything() == before


async def test_it_leaves_with_the_node_and_never_leaves_strays(client):
    region = await new_region(client, "独立区")
    other = await call(client, "POST", f"/regions/{region['id']}/roots", title="另一个")
    await place(client, other["id"], "independent")
    child = await call(client, "POST", f"/nodes/{other['id']}/children", title="下面的")
    await place(client, child["id"], "independent")
    before = await everything()
    await place(client, other["id"], "main", 409)
    await call(client, "DELETE", f"/nodes/{other['id']}", 400)
    assert await everything() == before
    await call(client, "DELETE", f"/nodes/{child['id']}")
    await call(client, "DELETE", f"/nodes/{other['id']}")
    assert (await everything())["node_placements"] == []
    await place(client, region["rootNodeId"], "independent")
    async for session in app.dependency_overrides[get_db]():
        # 旧版本不认识它，删节点时不会顺手删掉
        await session.execute(text("INSERT INTO node_placements VALUES ('早就没了的', 'x')"))
        await session.commit()
        await init_db(session.bind)
    assert len((await everything())["node_placements"]) == 1
    await call(client, "DELETE", f"/regions/{region['id']}")
    assert (await everything())["node_placements"] == []


async def test_new_capsules_never_push_it_out(client):
    """超过 20 条时，自由区和已有胶囊都要保留。"""
    region, a, b = await two(client)
    await merge(client, region, a, b)
    await place(client, a, "independent")
    await place(client, b, "independent")
    for number in range(21):
        await call(client, "POST", "/capsules", title=f"灵感{number}")
    assert len(await call(client, "GET", "/capsules")) == 21
    now = await nodes_of(client, region)
    assert [now[key]["placement"] for key in (a, b)] == ["independent", "independent"]
    assert len(await call(client, "GET", f"/nodes/{a}/messages")) == 4


async def test_asking_is_not_affected(client):
    region = await new_region(client, "梯度下降")
    first = await ask(client, region["rootNodeId"], "步长怎么选")
    child = await call(client, "POST", f"/nodes/{region['rootNodeId']}/children", title="学习率", forkMessageId=first["id"])
    assert (await place(client, region["rootNodeId"], "independent", 409))["detail"]["code"] == "node_has_children"
    await place(client, child["id"], "independent")
    answer = await ask(client, child["id"], "怎么衰减")
    assert answer["context"]["inheritedMessages"] == 2  # 放到一边的，该看得到还是看得到


async def test_pair_and_drag_have_one_commit_and_ordered_history(client):
    region, a, b = await two(client)
    merged = await merge(client, region, a, b)
    forbid("移动融合来源和坐标无需调用模型")
    request = {"placement": "independent", "regionId": region, "companionId": a}
    path = f"/nodes/{b}/placement"
    await call(client, "PUT", path, **request)
    await call(client, "PUT", path, **request)
    nodes = await nodes_of(client, region)
    assert all(nodes[key]["placement"] == "independent" and nodes[key]["lockedBy"] == merged["id"] for key in [a, b])
    assert nodes[merged["resultId"]]["placement"] == "main"
    drop = {"placement": "main", "regionId": region, "at": {"x": -75, "y": 18.25}}
    await call(client, "PUT", path, **drop)
    await call(client, "PUT", path, **drop)
    after = await nodes_of(client, region)
    assert after[a]["placement"] == "independent" and after[b]["placement"] == "main"
    timeline = await call(client, "GET", f"/regions/{region}/timeline")
    moves = [(s["nodeId"], s["data"]["to"]) for s in timeline if s["kind"] == "placement"]
    assert moves == [(b, "independent"), (a, "independent"), (b, "main")]
    layout = await call(client, "GET", f"/regions/{region}/layout")
    assert timeline[-1]["kind"] == "move"
    assert layout == timeline[-1]["data"] == {"positions": [{"nodeId": b, **drop["at"]}]}


async def test_placement_rejects_bad_second_source_and_coordinates_before_write(client):
    first = await new_region(client, "一")
    other = await new_region(client, "二")
    key = first["rootNodeId"]
    path = f"/nodes/{key}/placement"
    before = await everything()
    for data in [
        {"companionId": key}, {"companionId": other["rootNodeId"]}, {"regionId": other["id"]},
        {"at": {"x": 1, "y": 2}}, {"companionId": ""}, {"companionId": "x" * 65},
        {"companionId": key, "at": {"x": 1, "y": 2}}, {"companionId": [key]},
    ]:
        await call(client, "PUT", path, 422, placement="independent", **data)
    await call(client, "PUT", path, 404, placement="independent", companionId="missing")
    await call(client, "PUT", path, 422, placement="main", companionId="missing", at={"x": 2, "y": 3})
    for bad in [{"x": False, "y": 1}, {"x": 1}, {"x": 2, "y": "NaN"}, {"x": 0, "y": 2, "nodeId": key}]:
        await call(client, "PUT", path, 422, placement="main", at=bad)
    assert await everything() == before


async def test_second_placement_storage_error_rolls_back_both_and_replay(client, monkeypatch):
    region = await new_region(client, "来源")
    second = await call(client, "POST", f"/regions/{region['id']}/roots", title="另一个来源")
    original = NodeRepository.place
    written = []

    async def fail_last(repo, node, placement):
        await original(repo, node, placement)
        written.append(node.id)
        if node.id == second["id"]:
            raise ValueError("第二个来源写入失败")

    monkeypatch.setattr(NodeRepository, "place", fail_last)
    before = await everything()
    await call(client, "PUT", f"/nodes/{region['rootNodeId']}/placement", 422,
               placement="independent", companionId=second["id"])
    assert written == [region["rootNodeId"], second["id"]]
    assert await everything() == before


async def test_coordinate_failure_undoes_placement_layout_and_history(client, monkeypatch):
    region = await new_region(client, "撤销拖动")
    origin = region["rootNodeId"]
    await place(client, origin, "independent")
    before = await everything()
    original = LayoutRepository.upsert_many

    async def fail_after_write(repo, points):
        await original(repo, points)
        raise ValueError("落点写入失败")

    monkeypatch.setattr(LayoutRepository, "upsert_many", fail_after_write)
    failed = await call(client, "PUT", f"/nodes/{origin}/placement", 422, placement="main", at={"x": 9, "y": 5})
    assert failed["detail"] == "落点写入失败"
    assert await everything() == before
