"""融合之后：来源只能看，消解放开，删除、延伸、导出、回放都说得清。"""

import asyncio

from sqlalchemy import text

from app.main import app
from infra.db import get_db, init_db
from tests.bigbang_helpers import report_body, saved_report
from tests.http_helpers import ask
from tests.merge_helpers import call, everything, forbid, merge, new_id, nodes_of, pick, preview, two, watch


async def run_sql(statement: str) -> None:
    async for session in app.dependency_overrides[get_db]():
        await session.execute(text(statement))
        await session.commit()


# ── 只能看 ──

async def test_sources_are_read_only_until_dissolved(client):
    region, a, b = await two(client)
    root = next(key for key, node in (await nodes_of(client, region)).items() if key not in (a, b))
    answers = [item for item in await call(client, "GET", f"/nodes/{a}/messages") if item["role"] == "assistant"]
    card, = await call(client, "POST", f"/nodes/{a}/knowledge", message_id=answers[0]["id"])
    child = (await call(client, "POST", f"/nodes/{a}/children", title="已有的分支", forkMessageId=answers[0]["id"]))["id"]
    done = await merge(client, region, a, b)
    result = done["resultId"]

    async def refused(method: str, path: str, status: int = 409, **body) -> None:
        answer = await call(client, method, path, status, **body)
        assert "融合" in str(answer["detail"]), answer

    before = await everything()
    forbid("不该用到模型")
    for source in (a, b):
        await refused("POST", f"/nodes/{source}/messages?stream=v2", content="还想问")
        await refused("PATCH", f"/nodes/{source}", 400, title="改名")
        await refused("POST", f"/nodes/{source}/children", title="新分支")
        await refused("DELETE", f"/nodes/{source}", 400)
    await refused("DELETE", f"/nodes/{root}", 400)  # 整棵子树里有来源
    await refused("DELETE", f"/nodes/{result}", 400)
    upstream = await call(client, "DELETE", f"/nodes/{child}/knowledge/{card['id']}", 409)
    assert "回到来源节点" in upstream["detail"]
    await refused("DELETE", f"/nodes/{a}/knowledge/{card['id']}")
    await refused("POST", f"/regions/{region}/abstract")
    await preview(client, region, a, root, status=409)
    assert await everything() == before
    watch()
    await refused("POST", f"/nodes/{a}/knowledge", message_id=answers[1]["id"])

    # 别的照常：已有的分支接着聊，拖动位置，新节点接着聊
    await ask(client, child, "分支接着问")
    await ask(client, result, "新节点接着问")
    await call(client, "PUT", f"/regions/{region}/layout", positions=[{"nodeId": a, "x": 1, "y": 2}])

    kept = await call(client, "GET", f"/nodes/{result}/messages")
    ended = await call(client, "POST", f"/regions/{region}/merges/{done['id']}/dissolve")
    assert not ended["active"] and ended["sections"] == done["sections"]
    nodes = await nodes_of(client, region)
    assert not any(node["lockedBy"] for node in nodes.values())
    assert nodes[result]["mergeId"] == done["id"] and await call(client, "GET", f"/nodes/{result}/messages") == kept
    await ask(client, a, "又能问了")
    # 再消解一次什么都不发生
    before = await everything()
    assert not (await call(client, "POST", f"/regions/{region}/merges/{done['id']}/dissolve"))["active"]
    assert await everything() == before
    # 消解之后可以再融合一次
    await merge(client, region, a, b)


async def test_a_question_racing_a_merge_never_slips_in(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    apply = client.post(f"/api/v1/regions/{region}/merges/apply", json={
        "id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": pick(draft, "步长", "梯度噪声"),
    })
    merged, _ = await asyncio.gather(apply, client.post(f"/api/v1/nodes/{a}/messages?stream=v2", json={"content": "抢着问"}))
    asked = any(item["content"] == "抢着问" for item in await call(client, "GET", f"/nodes/{a}/messages"))
    locked = bool((await nodes_of(client, region))[a]["lockedBy"])
    assert locked == (merged.status_code == 200) and not (asked and locked)


# ── 删除 ──

async def test_deleting_a_source_keeps_the_summary_and_drops_the_quotes(client):
    region, a, b = await two(client)
    done = await merge(client, region, a, b)
    await call(client, "POST", f"/regions/{region}/merges/{done['id']}/dissolve")
    await call(client, "DELETE", f"/nodes/{a}")
    left = await call(client, "GET", f"/regions/{region}/merges/{done['id']}")
    assert [source["title"] for source in left["sources"]] == [None, "小批量"]
    assert [section["text"] for section in left["sections"]] == [section["text"] for section in done["sections"]]
    assert {quote["nodeId"] for section in left["sections"] for quote in section["quotes"]} == {b}
    assert (await nodes_of(client, region))[done["resultId"]]["sources"] == [{"sourceId": b, "kind": "merge", "through": None}]


async def test_deleting_the_result_or_the_region_leaves_nothing_behind(client):
    region, a, b = await two(client)
    done = await merge(client, region, a, b)
    await call(client, "POST", f"/regions/{region}/merges/{done['id']}/dissolve")
    await call(client, "DELETE", f"/nodes/{done['resultId']}")
    await call(client, "GET", f"/regions/{region}/merges/{done['id']}", 404)
    assert {a, b} <= (await nodes_of(client, region)).keys()
    await merge(client, region, a, b)
    await call(client, "DELETE", f"/regions/{region}")
    assert {name: rows for name, rows in (await everything()).items() if rows} == {}


async def reopen() -> None:
    """像重新打开应用那样，再走一遍启动时的检查。"""
    async for session in app.dependency_overrides[get_db]():
        await init_db(session.bind)


async def test_an_older_version_deleting_nodes_never_leaves_anyone_stuck(client):
    region, a, b = await two(client)
    done = await merge(client, region, a, b)
    before = await everything()
    await reopen()
    assert await everything() == before  # 好好的融合，重开多少次都不动
    await run_sql(f"DELETE FROM nodes WHERE id = '{a}'")
    await reopen()
    nodes = await nodes_of(client, region)
    assert nodes[b]["lockedBy"] is None and nodes[done["resultId"]]["mergeId"] == done["id"]
    assert not (await call(client, "GET", f"/regions/{region}/merges/{done['id']}"))["active"]
    await call(client, "DELETE", f"/nodes/{done['resultId']}")
    again = await call(client, "POST", f"/regions/{region}/roots", title="再来一个")
    await ask(client, again["id"], "步长太大会来回震荡吗")
    second = await merge(client, region, again["id"], b)
    await run_sql(f"DELETE FROM nodes WHERE id = '{second['resultId']}'")
    await reopen()
    assert not any(node["lockedBy"] for node in (await nodes_of(client, region)).values())
    await ask(client, b, "又能问了")


# ── 延伸 ──

async def test_extending_branches_from_one_and_only_mentions_the_other(client):
    region, a, b = await two(client)
    answer = next(item for item in await call(client, "GET", f"/nodes/{b}/messages") if item["role"] == "assistant")
    forbid("延伸不用模型")
    body = {"id": new_id(), "sourceId": a, "targetId": b, "forkMessageId": answer["id"], "title": "带着步长再想"}
    node = await call(client, "POST", f"/regions/{region}/extensions", **body)
    assert (node["parentId"], node["depth"]) == (b, 1) and node["sources"] == [
        {"sourceId": b, "kind": "branch", "through": answer["id"]}, {"sourceId": a, "kind": "related", "through": None},
    ]
    assert not any(item["lockedBy"] for item in (await nodes_of(client, region)).values())
    llm = watch()
    await ask(client, node["id"], "接着问")
    assert "样本太少梯度噪声会变大吗" in llm.seen[0] and "步长太大" not in llm.seen[0] and "秘密" not in llm.seen[0]
    await call(client, "POST", f"/regions/{region}/extensions", 422, **{**body, "id": new_id(), "sourceId": b})
    await call(client, "POST", f"/regions/{region}/extensions", 404, **{**body, "id": new_id(), "sourceId": "没有"})


# ── 别处也说得清 ──

async def test_export_report_and_relations_know_about_it(client):
    region, a, b = await two(client)
    watch()
    done = await merge(client, region, a, b, question="怎么区分？")
    answer = await ask(client, done["resultId"], "步长太大会来回震荡吗，再说一次")
    body = await report_body(client, region, done["resultId"])
    report = await saved_report(client, region, body)
    title = (await nodes_of(client, region))[done["resultId"]]["title"]
    assert answer["seq"] == 2 and report["content"]["stats"]["rounds"] == 8
    assert {(s["nodeId"], s["nodeTitle"]) for s in report["sources"]} == {(done["resultId"], title)}
    markdown = (await client.get(f"/api/v1/regions/{region}/export")).text
    assert "*由「学习率」「小批量」融合而来*" in markdown and "**融合摘要**" in markdown and "想弄清的问题：怎么区分？" in markdown
    found = await call(client, "POST", f"/regions/{region}/relations/preview", focusId=done["resultId"])
    assert found["items"] == [] and found["coverage"]["connected"] == 2


async def test_every_move_is_in_the_replay(client):
    region, a, b = await two(client)
    done = await merge(client, region, a, b)
    await call(client, "POST", f"/regions/{region}/merges/{done['id']}/dissolve")
    answer = next(item for item in await call(client, "GET", f"/nodes/{b}/messages") if item["role"] == "assistant")
    child = await call(client, "POST", f"/regions/{region}/extensions", sourceId=a, targetId=b, forkMessageId=answer["id"], title="延伸")
    steps = (await call(client, "GET", f"/regions/{region}/timeline"))[-3:]
    assert [(step["kind"], step["nodeId"], step["inferred"]) for step in steps] == [
        ("merge", done["resultId"], False), ("dissolve", done["resultId"], False), ("extend", child["id"], False),
    ]
    assert steps[0]["data"]["sources"] == [a, b]
    assert steps[2]["data"]["reference"] == a and steps[2]["data"]["parent"] == b
