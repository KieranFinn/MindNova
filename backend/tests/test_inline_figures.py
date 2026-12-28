"""普通回答保持文字，经明确图解请求后才落图；单轮追问可修改已授权的字段。"""
import asyncio
import json
import uuid
from unittest.mock import patch

import pytest

from app.deps import get_llm_client, get_model_profiles
from app.main import app
from domain.figure_blocks import ANSWER_SLOT, blocks
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from infra.llm_client import FakeLLMClient
from tests.graphics_examples import CASES, explanation, quantitative
from tests.http_helpers import new_region, post_and_hang_up


EXAMPLES = [(name, *fields[:5]) for name, fields in CASES.items()]
VIEW = dict(x=.19, y=-.1, zoom=1.3, yaw=.7, pitch=-.6, selected=1)


def route(node):
    return f"/api/v1/nodes/{node}"


def key():
    return str(uuid.uuid4())


async def chat(client, node, question, **kw):
    body = {"content": question, "request_id": key(), "figures": "auto", **kw}
    return await client.post(route(node) + "/messages?stream=v2", json=body)


async def figures(client, node):
    res = await client.get(route(node) + "/figures")
    assert res.status_code == 200
    return res.json()


async def change(client, path, revision, action, **kw):
    body = {"revision": revision, "action": action, "requestId": key(), **kw}
    return await client.put(path, json=body)


async def illustrate(client, region, kind, answer=None, *, question=None):
    """正常聊天不自动作图。替换模型传输，走正式的审图、生成讲解、保存和回读流程。"""
    node = region["rootNodeId"]
    before = await figures(client, node)
    with patch.dict(app.dependency_overrides):
        if answer:
            response(answer)
        reply = await chat(client, node, question or CASES[kind][0])
    assert "event: done" in reply.text
    message = (await client.get(route(node) + "/messages")).json()[-1]
    assert message["status"] == "completed" and await figures(client, node) == before
    if answer:
        assert message["content"] == answer
    stages = []

    class Plans:
        async def chat_stream(self, messages, json_output=False):
            data = json.loads(messages[-1]["content"])
            assert data["target"]["question"] and data["target"]["answer"]
            stages.append("figure" in data)
            yield json.dumps(explanation(kind) if stages[-1] else quantitative(kind), ensure_ascii=False)

    payload = dict(requestId=key(), regionId=region["id"], messageId=message["id"], revision=message["revision"], modelVersion=0)
    offline = ModelProfiles.single(ModelSettings("openai", "fixture", "http://127.0.0.1:1"))
    with patch.dict(app.dependency_overrides, {get_llm_client: Plans, get_model_profiles: lambda: offline}):
        result = await client.post(route(node) + "/illustrations", json=payload)
    assert result.status_code == 200, result.text
    record = result.json()
    assert stages == [False, True] and record["spec"]["walk"]["steps"][-1]["result"] == "得到两个位置之差"
    assert record["version"] == record["revision"] == 1
    assert record["anchors"] == [{"messageId": message["id"], "slot": ANSWER_SLOT, "version": 1}]
    assert await figures(client, node) == [*before, record]
    return record


@pytest.mark.parametrize("kind,question,param,v,follow,expected", EXAMPLES)
async def test_embedded_flow(client, kind, question, param, v, follow, expected):
    region = await new_region(client)
    node = region["rootNodeId"]
    record = await illustrate(client, region, kind, question=question)
    assert record["spec"]["kind"] == ("network" if kind == "network" else "scene")
    path = route(node) + "/figures/" + record["id"]
    state = {"view": VIEW, "params": {param: v}, "step": 12, "time": 2.5}
    draft = (await change(client, path, 1, "draft", state=state)).json()
    assert draft["state"] == state and draft["revision"] == 2 and draft["version"] == 1
    target = {"id": record["id"], "revision": 2}
    cost = await client.post(route(node) + "/context/estimate", json={"question": follow, "figure": target, "figures": "auto"})
    assert any(part["kind"] == "figure" for part in cost.json()["parts"])
    request = key()
    response("已应用。" + fence("patch", params={param: expected}) + "继续比较。")
    sent = await chat(client, node, follow, request_id=request, figure=target)
    assert "event: done" in sent.text
    saved, = await figures(client, node)
    assert saved["version"] == saved["revision"] == 3 and saved["id"] == target["id"]
    assert saved["state"] == {**state, "params": {param: expected}}
    latest = (await client.get(route(node) + "/messages")).json()[-1]
    assert saved["anchors"][-1] == {"messageId": latest["id"], "slot": 0, "version": 3}
    assert latest["context"]["used"] == cost.json()["used"]
    assert latest["context"]["figureId"] == record["id"]
    replay = await chat(client, node, follow, request_id=request, figure=target)
    assert "event: done" in replay.text and "event: delta" not in replay.text
    assert [saved] == await figures(client, node)
    assert (await chat(client, node, follow, figure=target)).status_code == 409
    restore = await change(client, path, 3, "restore", version=2)
    assert restore.status_code == 200 and restore.json()["state"] == state
    edited = await change(client, path, 4, "save", state={"params": {param: v}})
    assert edited.json()["version"] == edited.json()["revision"] == 5
    history = (await client.get(path + "/versions")).json()
    assert [s["source"] for s in history] == ["initial", "snapshot", "patch", "restore", "save"]
    assert [s["version"] for s in history] == list(range(1, 6))
    assert history[1]["state"] == state and history[2]["state"] == saved["state"]
    assert all(s["spec"] == record["spec"] for s in history)


def fence(kind, **kw):
    return "\n```mindnova\n" + json.dumps({"kind": kind, **kw}, ensure_ascii=False) + "\n```\n"


def response(text):
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(text, chunk_delay=0)


async def test_valid_siblings_survive_bad_fences_and_forged_patch(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    mixed = (
        "看下降轨迹。" + fence("patch", params={"rate": .1}) + fence("gradient")
        + fence("function", expression="window.alert(1)") + fence("solar") + "再看轨道。"
        + fence("custom", js="circle(a,b,c,1);") + fence("wrong") + fence("flow") + fence("chart", values=[1])
        + fence("algorithm", values=[1, 2]) + "\n```mindnova\n未闭合"
    )
    assert [item.slot for item in blocks(mixed)] == list(range(10))
    first = await illustrate(client, region, "gradient", mixed)
    other = await illustrate(client, region, "solar")
    records = [first, other]
    response(
        fence("patch", params={"velocity": 1}) + fence("patch", id=records[1]["id"], params={"rate": .1})
        + fence("patch", params={"rate": 2}) + fence("patch", params={"rate": 1}) + fence("solar")
    )
    reply = await chat(client, node, "只把学习率设为2", figure={"id": records[0]["id"], "revision": 1})
    assert "event: done" in reply.text
    target, *others = await figures(client, node)
    assert target["state"] == {"params": {"rate": 2}}
    assert target["revision"] == target["version"] == 2
    assert target["anchors"][-1]["slot"] == 2 and others == records[1:]


async def test_custom_is_one_turn_only_and_plain_turns_do_not_inject_figures(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    text = "看一个示例。" + fence("custom", js="circle(a,b,c,1);") + "下文说明。"
    response(text)
    for mode in ("auto", "prefer", "off", None):
        question = "请画相位花环" if mode in ("off", None) else "我想看梯度下降"
        result = await chat(client, node, question, figures=mode)
        assert "event: done" in result.text
        assert not await figures(client, node)
    assert "event: done" in (await chat(client, node, "自定义一个相位花环")).text
    assert not await figures(client, node)
    response("用相位变化画出轨迹。")
    created = await illustrate(client, region, "custom")
    assert created["spec"]["kind"] == "scene" and "js" not in created["spec"]
    await chat(client, node, "画另一幅实验", figures="prefer")
    assert await figures(client, node) == [created]
    response(fence("gradient"))
    await chat(client, node, "请只用文字讲解梯度下降，不要图示", figures="prefer")
    await chat(client, node, "请给我一幅图", figures="off")
    await client.post(route(node) + "/messages", json={"content": "请演示梯度下降"})
    assert await figures(client, node) == [created]


async def test_manual_write_is_strict_and_idempotent(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    record = await illustrate(client, region, "gradient")
    path = route(node) + "/figures/" + record["id"]
    for body in (
        {"action": "draft"}, {"action": "save", "version": 1, "state": {}}, {"action": "restore"},
        {"action": "restore", "version": 1, "state": {}}, {"action": "draft", "state": {"params": {"speed": 3}}},
        {"action": "draft", "state": {"__proto__": {}}}, {"action": "draft", "state": {"time": -1}},
        {"action": "draft", "state": {"view": {"x": 0}}}, {"action": "delete"}, {"action": "patch"},
        {"action": "draft", "state": {}, "spec": {"kind": "solar"}}, {"action": "save", "state": {}, "revision": True},
    ):
        bad = await client.put(path, json={"requestId": key(), "revision": 1, **body})
        assert bad.status_code == 422
    assert (await change(client, path, 1, "restore", version=999)).status_code == 404
    assert (await change(client, path, 1, "restore", version=2**63)).status_code == 422
    assert await figures(client, node) == [record]
    state = {"params": {"rate": .13}}
    request = key()
    one = await change(client, path, 1, "save", state=state, requestId=request)
    repeated = await change(client, path, 1, "save", state=state, requestId=request)
    assert one.status_code == repeated.status_code == 200
    assert one.json() == repeated.json()
    wrong = await change(client, path, 1, "save", state={}, requestId=request)
    assert wrong.status_code == 409 and wrong.json()["detail"]["code"] == "request_reused"
    stale = await change(client, path, 1, "draft", state={})
    assert stale.status_code == 409 and stale.json()["detail"]["code"] == "figure_changed"
    await change(client, path, 2, "draft", state={"params": {"rate": .33}})
    restored = (await change(client, path, 3, "restore", version=1)).json()
    assert restored["version"] == 4 and restored["state"] == {}
    versions = (await client.get(path + "/versions")).json()
    assert [v["source"] for v in versions] == ["initial", "save", "snapshot", "restore"]
    assert versions[2]["state"] == {"params": {"rate": .33}}
    replay = (await change(client, path, 1, "save", state=state, requestId=request)).json()
    assert replay == restored and (await client.get(path + "/versions")).json() == versions


async def test_one_node_one_figure_permission_and_parent_history(client):
    from tests.merge_helpers import watch

    reg = await new_region(client)
    node = reg["rootNodeId"]
    other = await new_region(client, "另一个区域")
    first = await illustrate(client, reg, "custom", (
        "参考第一组数据。" + fence("custom", title="不外发的标题", html="<p>本地图签</p>", js="const amber=3;circle(a,b,c,amber);")
        + "接着看第二幅。" + fence("solar", title="不外发的轨道", params={"earthMass": 19.313})
    ))
    second = await illustrate(client, reg, "solar")
    child = (await client.post(
        route(node) + "/children", json={"title": "分支", "forkMessageId": first["anchors"][0]["messageId"]},
    )).json()["id"]
    assert await figures(client, child) == []
    path = route(node) + "/figures/" + first["id"]
    await change(client, path, 1, "draft", state={"params": {"a": 4.1536}, "view": {**VIEW, "x": .31753}, "step": 8})
    selected = {"id": first["id"], "revision": 2}
    watcher = watch()
    for wrong in (child, other["rootNodeId"]):
        invalid = route(wrong) + "/figures/" + first["id"]
        assert (await client.get(invalid + "/versions")).status_code == 404
        assert (await change(client, invalid, 2, "save", state={})).status_code == 404
        assert (await chat(client, wrong, "猜参数", figure=selected)).status_code == 404
        res = await client.post(route(wrong) + "/context/estimate", json={"question": "看看", "figure": selected})
        assert res.status_code == 404
    assert (await client.get(route(node) + "/figures?regionId=" + other["id"])).status_code == 404
    assert (await client.get(path + "/versions?regionId=" + other["id"])).status_code == 404
    assert (await change(client, path + "?regionId=" + other["id"], 2, "save", state={})).status_code == 404
    assert (await chat(client, node, "调参", figure=selected, figures="off")).status_code == 422
    assert (await chat(client, node, "调参", figure={**selected, "params": {"a": 1}})).status_code == 422
    assert not watcher.seen
    await chat(client, node, "是什么原因？", figure=selected)
    await chat(client, child, "继续", figures="off")
    await chat(client, node, "再聊别的")
    assert len(watcher.seen) == 3
    for body in watcher.seen:
        for secret in ("不外发", "amber", "本地图签", "0.31753", "19.313", first["id"], second["id"], "```mindnova\n{\"kind\":\"custom\""):
            assert secret not in body
    assert "4.1536" in watcher.seen[0] and '"step":8' in watcher.seen[0]
    assert all("4.1536" not in text for text in watcher.seen[1:])
    assert "参考第一组数据。" in watcher.seen[1] and "接着看第二幅。" in watcher.seen[1]
    assert (await figures(client, node))[0]["revision"] == 2


async def test_only_focused_figure_is_locked_during_generation(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    a = await illustrate(client, region, "gradient")
    b = await illustrate(client, region, "gradient")
    path = route(node) + "/figures/"
    ready, resume = asyncio.Event(), asyncio.Event()

    class Pausing:
        async def chat_stream(self, messages):
            yield "只调整第一幅。" + fence("patch", params={"rate": 2})
            ready.set()
            await resume.wait()
            yield "其他不变。"

    app.dependency_overrides[get_llm_client] = Pausing
    reply = asyncio.create_task(chat(client, node, "学习率调大十倍", figure={"id": a["id"], "revision": 1}))
    try:
        await asyncio.wait_for(ready.wait(), timeout=4)
        assert await figures(client, node) == [a, b]
        blocked = await change(client, path + a["id"], 1, "draft", state={})
        assert blocked.status_code == 409 and blocked.json()["detail"]["code"] == "figure_busy"
        second = await change(client, path + b["id"], 1, "save", state={"params": {"x0": 5}})
        assert second.status_code == 200
    finally:
        resume.set()
        done = await asyncio.wait_for(reply, timeout=4)
    assert "event: done" in done.text
    changed, other = await figures(client, node)
    assert changed["state"] == {"params": {"rate": 2}} and other == second.json()


async def test_interrupted_patch_stays_uncommitted_and_retry_needs_original_focus(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    original = await illustrate(client, region, "gradient")
    focus = {"id": original["id"], "revision": 1}
    request = key()
    question = "学习率调大十倍"

    class Disconnecting:
        async def chat_stream(self, messages):
            yield fence("patch", params={"rate": 2}) + "\n仍在生成"
            await asyncio.Event().wait()

    app.dependency_overrides[get_llm_client] = Disconnecting
    body = {"requestId": request, "content": question, "figure": focus, "figures": "auto"}
    await post_and_hang_up(route(node) + "/messages?stream=v2", body, "仍在生成")
    assert await figures(client, node) == [original]
    messages = (await client.get(route(node) + "/requests/" + request)).json()
    assert messages[1]["status"] == "interrupted" and messages[0]["context"]["figureId"] == original["id"]
    response("调整。" + fence("patch", params={"rate": 2}) + "结束。")
    missing = await chat(client, node, question, request_id=request)
    assert missing.status_code == 409 and missing.json()["detail"]["code"] == "figure_required"
    wrong = await chat(client, node, question, request_id=request, figure={"id": key(), "revision": 1})
    assert wrong.status_code == 409 and wrong.json()["detail"]["code"] == "request_reused"
    result = await chat(client, node, question, request_id=request, figure=focus)
    assert "event: done" in result.text
    final, = await figures(client, node)
    assert final["id"] == original["id"] and final["version"] == 2 and len(final["anchors"]) == 2
    assert final["anchors"][-1]["messageId"] == messages[1]["id"]
