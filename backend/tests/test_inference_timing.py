"""临时库与本机替身。按实际调用计时，绝不重复请求模型。"""
import asyncio
from types import SimpleNamespace

import pytest

from app.deps_study import get_embedded_intent
from app.main import app
from domain.local_intent import InferenceUsage, ReviewInterrupted
from services.inference_timing import Timings, first_chunk, measure, track_calls, visible_runs
from tests.http_helpers import new_region
from tests.test_intent import Model, ROOT, start, use_model
from tests.test_node_basis import Local, send, settled
from tests.test_node_preview import preview
from tests.test_practice_intent import Session


async def runs(client, node, **options):
    return (await preview(client, node, **options))["preview"]["runs"]


async def test_live_review_and_prediction_times_are_private_and_not_replayed(client):
    local = Local()
    local.wait.clear()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    node = (await new_region(client, "光照"))["rootNodeId"]
    message = await send(client, node, "为什么有影子？", "物体挡住了光。")
    try:
        await asyncio.wait_for(local.started.wait(), 2)
        [item] = await runs(client, node)
        assert item["label"] == "节点整理" and item["seq"] == 2 and item["status"] == "running"
    finally:
        local.wait.set()
        await settled()
    [finished] = await runs(client, node)
    assert finished["kind"] == "local" and finished["status"] == "completed"
    assert finished["elapsedMs"] >= item["elapsedMs"] and finished["firstMs"] is None
    assert "光" not in str(finished) and message["id"] not in str(finished)
    assert not await runs(client, node, omitSources=[message["id"]])
    assert not await runs(client, (await new_region(client, "另一个节点"))["rootNodeId"])
    assert len(local.calls) == 1


async def test_local_prediction_idea_and_description_share_the_current_node(client):
    session = Session(client)
    await session.start()
    for kind in ("chat", "branches", "name"):
        result = await session.predict(session.first, kind)
        assert result.status_code == 200, result.text
    rows = await runs(client, session.root)
    assert [r["label"] for r in rows] == ["节点整理", "对话补全", "虚节点预测", "新思路名称"]
    assert all(r["kind"] == "local" and r["seq"] == 2 for r in rows)


async def test_streaming_merged_call_and_retry_only_count_once(client):
    node, body = await start(client)
    model = Model({"completion":"怎样比较？", "first":"怎么验证？",
                   "branches":[{"title":"距离","question":"改变距离会怎样？"}]})
    use_model(model)
    for _ in range(2):
        result = await client.post(ROOT+node+"/intent", headers={"Accept":"text/event-stream"},
                                   json={**body, "withFirst":True, "withDirections":True, "automatic":True})
        assert result.status_code == 200 and "event: suggestions" in result.text, result.text
    [item] = await runs(client, node)
    assert len(model.calls) == 1 and item["label"] == "对话补全 · 分支首问 · 虚节点预测"
    assert item["kind"] == "api" and item["model"] == "mock" and item["seq"] == 2
    assert 0 <= item["firstMs"] <= item["elapsedMs"] and item["status"] == "completed"
    assert "怎么验证" not in str(item) and "127.0.0.1" not in str(item)


async def test_isolated_clocks_do_not_reuse_a_previous_model_reading():
    local = SimpleNamespace(runtime=SimpleNamespace(usage=None), choice=SimpleNamespace(selected="Q4_K_M"))
    history = Timings()
    async def call(message, error):
        with measure("n", message, "预测", local=local):
            await asyncio.sleep(0)
            if error:
                raise error
            local.runtime.usage = InferenceUsage(0, 0, 1, 3, 1, 2, 1, 2, 3)
    with track_calls(history):
        await call("a", None)
        for error in (ReviewInterrupted, ValueError, asyncio.CancelledError):
            with pytest.raises(error):
                await call("a", error)
        with measure("n", "b", "其他"):
            first_chunk("")
            first_chunk("内容")
        items = visible_runs("n", {"a":2})
        assert [i["status"] for i in items] == ["completed","cancelled","failed","cancelled"]
        assert [i["inference_ms"] for i in items] == [3,None,None,None]
        assert [i["first_ms"] for i in items] == [1,None,None,None]
        assert visible_runs("n", {"b":4})[0]["first_ms"] is not None
        with track_calls(Timings()):
            assert not visible_runs("n", {"a":2})
    assert not visible_runs("n", {"a":2})
