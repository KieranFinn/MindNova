"""图谱独立区：先放一边。只改放在哪，别的一样都不动；不会像胶囊那样被挤掉。"""

import app.deps as deps  # noqa: F401
from app.main import app
from infra.db import get_db, init_db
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


async def test_it_leaves_with_the_node_and_never_leaves_strays(client):
    region = await new_region(client, "独立区")
    other = await call(client, "POST", f"/regions/{region['id']}/roots", title="另一个")
    child = await call(client, "POST", f"/nodes/{other['id']}/children", title="下面的")
    await place(client, other["id"], "independent")
    await place(client, child["id"], "independent")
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
    """独立区是长期的。胶囊满 20 条会挤掉最旧的，独立区不会。"""
    region, a, b = await two(client)
    await merge(client, region, a, b)
    await place(client, a, "independent")
    await place(client, b, "independent")
    for number in range(21):
        await call(client, "POST", "/capsules", title=f"灵感{number}")
    assert len(await call(client, "GET", "/capsules")) == 20
    now = await nodes_of(client, region)
    assert [now[key]["placement"] for key in (a, b)] == ["independent", "independent"]
    assert len(await call(client, "GET", f"/nodes/{a}/messages")) == 4


async def test_asking_is_not_affected(client):
    region = await new_region(client, "梯度下降")
    first = await ask(client, region["rootNodeId"], "步长怎么选")
    child = await call(client, "POST", f"/nodes/{region['rootNodeId']}/children", title="学习率", forkMessageId=first["id"])
    await place(client, region["rootNodeId"], "independent")
    answer = await ask(client, child["id"], "怎么衰减")
    assert answer["context"]["inheritedMessages"] == 2  # 放到一边的，该看得到还是看得到
