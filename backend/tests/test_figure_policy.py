"""初始生成、当前图示追问与普通对话的权限边界。"""

import asyncio
import json

import pytest

from app.config import settings
from app.deps import get_llm_client
from app.main import app
from domain.figure_blocks import blocks
from domain.figure_intent import HEADER, edit_request
from domain.figure_specs import RANGES, parse_body
from domain.figures import Choice
from services.figure_prompt import prepare
from tests.http_helpers import new_region
from tests.merge_helpers import watch
from tests.test_inline_figures import EXAMPLES, change, chat, fence, figures, key, response, route


@pytest.mark.parametrize("kind,question", [
    *[(k, q) for k, q, *_ in EXAMPLES],
    ("flow", "请给流程图"), ("tree", "请给树形图"), ("chart", "演示柱状图"), ("custom", "自定义相位花环"),
])
def test_prompt_examples_match_schema_and_never_teach_range_arrays(kind, question):
    prompt = prepare(question, Choice("auto"), None)
    example, = blocks(prompt.text)
    parsed = parse_body(example.body, custom=kind == "custom")
    assert parsed["kind"] == kind and parsed["params"] == {name: rule[2] for name, rule in RANGES[kind].items()}
    assert "禁止数组" in prompt.text or "严禁数组" in prompt.text
    assert "rate[" not in prompt.text and "x0[" not in prompt.text
    if kind == "solar":
        assert all(s in prompt.text for s in ("八组日心二体近似", "束缚轨道", "不模拟逃逸或行星互扰"))
    assert prepare(question, Choice("off"), None) is None


@pytest.mark.parametrize("question", [
    "", "你好", "怎么衰减比较好", "请把“梯度下降”翻译成英文", "Python 的函数怎样传参？",
    "用一句话解释神经网络", "请不要画图，解释地球公转", "只用文字解释频谱",
    "请介绍 JavaScript 闭包函数", "自定义字段如何保存", "什么是函数回调？",
    "What is a Python function?", "Text only, describe the solar system.", "Translate gradient descent.",
])
def test_plain_or_text_only_turns_need_no_optional_system_prompt(question):
    assert prepare(question, Choice("auto"), None) is None


@pytest.mark.parametrize("question", [
    "为什么现在出现了震荡？", "为什么学习率调大十倍就会震荡？", "如果学习率调为 2，会怎样？",
    "只解释现象，不要修改任何参数", "保持图示参数不变", "请勿调大步长", "怎么调学习率？", "解释参数变化的原因",
    "What if I set the rate to 0.3?", "Please don't modify the rate.", "Why is it oscillating?",
])
def test_explanations_remain_read_only(question):
    assert not edit_request(question)


@pytest.mark.parametrize("question", [
    "将学习率调成 0.2 并解释为什么", "先解释为什么，再把学习率设为 0.5。", "把地球质量增加十倍",
    "只修改初始速度", "把谐波项数调整到 4", "调大十倍", "改成降序", "a=1", "把 b 调小 10%",
    "Set rate to 0.5 and explain why.", "只改变偏置，其他参数不变",
])
def test_direct_requests_to_change_still_work(question):
    assert edit_request(question)


async def test_explanation_only_cannot_be_hijacked_by_a_model_patch(client):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, "演示梯度下降")
    record, = await figures(client, node)
    path = route(node) + "/figures/" + record["id"]
    draft = (await change(client, path, 1, "draft", state={"params": {"rate": 1.8, "curvature": 1.5}})).json()
    focus = {"id": record["id"], "revision": 2}
    read = await chat(client, node, "为什么现在出现了震荡？", figure=focus)
    assert "event: done" in read.text
    last = (await client.get(route(node) + "/messages")).json()[-1]
    assert "发散" in last["content"] and "```" not in last["content"]
    with pytest.MonkeyPatch.context() as patch:
        patch.setitem(app.dependency_overrides, get_llm_client, app.dependency_overrides[get_llm_client])
        response("不应应用。" + fence("patch", params={"rate": 1}))
        await chat(client, node, "为什么现在出现了震荡？", figure=focus)
    assert await figures(client, node) == [draft]
    await chat(client, node, "将学习率调成 0.2 并解释为什么", figure=focus)
    edited, = await figures(client, node)
    assert edited["state"] == {"params": {"rate": .2, "curvature": 1.5}}
    assert "最低点" in (await client.get(route(node) + "/messages")).json()[-1]["content"]


async def test_tiny_context_can_drop_optional_prompt_but_never_selected_state(client, monkeypatch):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, "演示太阳系")
    first, = await figures(client, node)
    watcher = watch()
    monkeypatch.setattr(settings, "max_context_tokens", 100)
    est = route(node) + "/context/estimate"
    body = {"question": "太阳系", "figures": "auto"}
    estimate = (await client.post(est, json=body)).json()
    assert "figure" not in [p["kind"] for p in estimate["parts"]]
    assert "event: done" in (await chat(client, node, "太阳系")).text
    assert all(HEADER not in prompt for prompt in watcher.seen)
    focus = {"id": first["id"], "revision": 1}
    estimate = (await client.post(est, json={**body, "figure": focus})).json()
    assert estimate["missing"] > 0 and "figure" in [p["kind"] for p in estimate["parts"]]
    calls = len(watcher.seen)
    result = await chat(client, node, "太阳系", figure=focus)
    assert result.status_code == 422 and len(watcher.seen) == calls
    assert await figures(client, node) == [first]


async def test_same_chat_request_replayed_across_windows_applies_only_one_patch(client):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, "演示太阳系")
    first, = await figures(client, node)
    focus = {"id": first["id"], "revision": 1}
    request_id = key()
    watcher = watch({HEADER: fence("patch", params={"earthMass": 10})})

    async def submit():
        return await chat(client, node, "把地球质量增加十倍", figure=focus, request_id=request_id)

    results = await asyncio.gather(*(submit() for _ in range(6)))
    assert any("event: done" in r.text for r in results)
    assert all(r.status_code in (200, 409) for r in results)
    final, = await figures(client, node)
    assert final["state"] == {"params": {"earthMass": 10}} and final["version"] == 2 and len(final["anchors"]) == 2
    assert "event: done" in (await submit()).text and len(watcher.seen) == 1
    messages = (await client.get(route(node) + "/requests/" + request_id)).json()
    assert len(messages) == 2 and messages[1]["id"] == final["anchors"][1]["messageId"]
    wrong = await chat(client, node, "改初始速度", figure=focus, request_id=request_id)
    assert wrong.status_code == 409 and wrong.json()["detail"]["code"] == "request_reused"


async def test_never_resend_unapproved_history_to_automatic_tools(client):
    node = (await new_region(client))["rootNodeId"]
    sensitive = "privateLabel"
    raw = "观察这个例子。\n" + fence("custom", html=f"<p>{sensitive}</p>", js="circle(1,2,3,1);") + "示例结束。"
    response(raw)
    await chat(client, node, "自定义交互图示")
    original, = await figures(client, node)
    msg = {"messageId": original["anchors"][0]["messageId"]}
    watcher = watch()
    for method in ("follow-ups", "knowledge"):
        result = await client.post(route(node) + "/" + method, json=msg)
        assert result.status_code == 200
    await chat(client, node, "继续", figures="off")
    await chat(client, node, "继续下一步", figures="prefer")
    assert len(watcher.seen) == 4
    assert all(sensitive not in prompt and "circle(1,2,3,1)" not in prompt for prompt in watcher.seen)
    assert all("观察这个例子。" in prompt and "示例结束。" in prompt for prompt in watcher.seen)
    assert not watcher.seen[-2].startswith(HEADER) and watcher.seen[-1].startswith(HEADER)


async def test_solar_parameter_edit_keeps_time_and_the_other_controls(client):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, "三维太阳系")
    record, = await figures(client, node)
    path = route(node) + "/figures/" + record["id"]
    state = {"time": 120.5, "step": 1446, "params": {"earthMass": 10, "speed": 2, "velocity": 1.2}}
    await change(client, path, 1, "draft", state=state)
    focus = {"id": record["id"], "revision": 2}
    await chat(client, node, "保留其他条件，只修改初始速度", figure=focus)
    edited, = await figures(client, node)
    assert edited["state"] == {**state, "params": {**state["params"], "velocity": 1.26}}
    patch = (await client.get(route(node) + "/messages")).json()[-1]["content"]
    assert json.loads(next(blocks(patch)).body)["params"] == {"velocity": 1.26}
