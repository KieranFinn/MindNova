"""节点内容只在本机按需展开。临时数据库走真实估算、分叉、作答与排除路径。"""
from app.deps_study import get_embedded_intent
from app.main import app
from infra.repositories.node_basis import BasisRepository
from services.context_estimate import ContextEstimator
from tests.conftest import create_region
from tests.http_helpers import new_region
from tests.test_context_native import exchange, local
from tests.test_node_basis import Local, ROOT, read, send, settled
from tests.test_practice_intent import Session


async def preview(client, root, **options):
    result = await client.post(ROOT + root + "/context/estimate", json={"includePreview": True, **options})
    assert result.status_code == 200, result.text
    return result.json()


async def test_notes_stop_before_the_last_two_turns_and_do_not_change_usage(client):
    model = Local()
    app.dependency_overrides[get_embedded_intent] = lambda: model
    root = (await new_region(client, "光照"))["rootNodeId"]
    first = await send(client, root, "物体为什么投影？", "光沿直线传播。")
    await settled()
    await send(client, root, "影长和高度的关系", "高度变化会改变影长。")
    await settled()
    await send(client, root, "如何测量？", "用直尺和支架。", review=None)
    await send(client, root, "还需要保持什么？", "保持位置不变。", review=None)
    basis, _ = await read(root)
    plain = (await client.post(ROOT + root + "/context/estimate", json={})).json()
    assert "preview" not in plain
    result = await preview(client, root)
    for key in ("used", "limit", "missing", "parts"):
        assert plain[key] == result[key]
    view = result["preview"]
    assert view["title"] == "光照"
    assert [t["seq"] for t in view["segments"][0]["turns"]] == [2, 4, 6, 8]
    assert view["segments"][0]["turns"][-1]["answer"] == "保持位置不变。"
    p = view["progress"]
    assert p["seq"] == 4 and p["initial"] == basis.initial and p["answer"] == basis.answer
    assert p["topics"] == [{"text": t.text, "merges": t.merges} for t in basis.topics]
    assert all(p[k] == v for k, v in basis.overview.parts().items())
    assert not any(key in str(view) for key in ("baseline", "receiver", "drift", "references", "proof"))
    for options in ({"omitSources": [first["id"]]}, {"omitContext": ["turn:" + first["id"]]},
                    {"question": "换个话题，讲讲音乐。"}):
        limited = (await preview(client, root, **options))["preview"]
        assert limited["progress"] is None and "物体为什么投影" not in str(limited)
    assert len(model.calls) == 2 and (await read(root))[0] == basis


async def test_preview_keeps_fork_point_and_suppresses_excluded_background(client):
    model = Local()
    app.dependency_overrides[get_embedded_intent] = lambda: model
    parent = (await new_region(client, "光影"))["rootNodeId"]
    anchor = await send(client, parent, "如何观察？", "物体遮挡光线。再移动手电筒。")
    await settled()
    answer = await client.post(ROOT + parent + "/children", json={
        "title": "灯的位置", "forkMessageId": anchor["id"], "selection": "物体遮挡光线。"})
    child = answer.json()["id"]
    await send(client, parent, "后来的问题", "分叉之后的内容", review=None)
    fresh = (await preview(client, child))["preview"]
    assert fresh["fork"]["selection"] == "物体遮挡光线。" and fresh["progress"] is None
    await send(client, child, "改写后的问题", "用固定支架测量。")
    await settled()
    view = (await preview(client, child))["preview"]
    assert view["progress"]["initial"] == "改写后的问题"
    assert view["fork"]["background"] == "物体遮挡光线" and "分叉之后" not in str(view)
    assert [s["title"] for s in view["segments"]] == ["光影", "灯的位置"]
    hidden = (await preview(client, child, omitSources=[anchor["id"]]))["preview"]
    assert not hidden["fork"] and not hidden["progress"] and "遮挡" not in str(hidden)


async def test_practice_refresh_does_not_require_a_new_chat_and_respects_revocation(client):
    session = Session(client)
    await session.start()
    async def signals(**kw):
        return (await preview(client, session.root, **kw))["preview"]["feedback"]
    initial = await signals()
    assert initial and initial == await signals()
    await session.record(4, 5, 6)
    updated = await signals()
    assert updated and updated != initial
    assert not await signals(skipStudy=True)
    await session.permission(False)
    assert not await signals()
    assert len(session.local.calls) == 1 and not session.local.inputs


async def test_preview_never_expands_selected_excerpts_or_hidden_code(db):
    root = (await create_region(db)).root_node_id
    await exchange(db, root, "固定力臂", "距离按毫米计。" + "普通材料。" * 300 + "中间原文" +
                   "背景材料。" * 1400 + "不得改变单位。")
    await exchange(db, root, "程序如何写？", "普通文字\n```python\nhidden_code()\n```")
    estimator = ContextEstimator(local(db, 380), BasisRepository(db))
    view = (await estimator.estimate(root, "继续上一步", include_preview=True)).preview
    assert view["segments"][0]["excerpt"]
    assert "中间原文" not in str(view) and "hidden_code" not in str(view) and "普通文字" in str(view)
