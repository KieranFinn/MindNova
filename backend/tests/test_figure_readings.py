"""模型旧参数干扰、确定值核算、局部流式检查及授权范围。"""
import math

import pytest

from app.deps import get_llm_client
from app.main import app
from domain.figure_facts import gradient, period_days, reading
from domain.figures import Figure, Instruction
from infra.llm_client import normalize_messages
from services.figure_explanations import checked, ground
from tests.http_helpers import new_region
from tests.test_inline_figures import VIEW, change, chat, figures, route


def sample(kind="gradient", **params):
    return Figure("private", "scope", 1, 1, {"kind": kind, "title": "私有图签"}, {"params": params, "step": 2}, ())


@pytest.mark.parametrize("rate,x0,regime", [
    (.25, -3, "单调收敛"), (.5, 4, "一步到达"), (.75, -3, "振荡收敛"),
    (1, 4, "等幅振荡"), (1.5, 4, "振荡发散"), (2, 0, "已在最低点"),
])
def test_convergence(rate, x0, regime):
    text = gradient(dict(rate=rate, x0=x0, curvature=2), 2)
    assert regime in text and f"x={x0*(1-rate*2)**2:g}。" in text


def test_quantities_match_analytical_reference():
    assert math.isclose(period_days(1, 1), 365.257, abs_tol=.005)
    for factor in (.5, 1, 1.1, 1.35):
        assert 100 < period_days(100, factor) < period_days(10, factor) < period_days(1, factor) < 1e5
    text = reading(sample("solar", earthMass=10, velocity=1.1))
    assert "0.00270%" in text and "3.0015e-05" in text
    assert f"{period_days(10, 1.1):.4f}" in text and f"{period_days(1, 1.1):.4f}" in text
    assert "第 13 次" in reading(sample("fourier", terms=7))
    assert "7.5 Hz" in reading(sample("fourier", terms=3, frequency=1.5))
    assert "[0, 0.25, 0]" in reading(sample("neural", input=0, bias=-1))
    assert not reading(sample("custom", a=3))
    fig = sample(rate=1.5, curvature=2)
    fig.state.update(step=999999, time=1)
    assert "第 2 步 x=16" in reading(fig)


@pytest.mark.parametrize("kind,prompt,params,question,wrong,expected", [
    ("gradient", "请演示梯度下降", dict(rate=1.5, curvature=2, x0=4), "为什么现在出现了震荡？",
     "当前 rate=0.2、curvature=1.5，倍率 1−0.2×1.5=0.7。|0.7|<1，轨迹单调衰减收敛，不会振荡。", "1−1.5×2=-2"),
    ("solar", "三维太阳系", dict(earthMass=10, velocity=1.1), "为什么这次质量改变对公转周期影响小？",
     "地球质量仅太阳的约三百万分之一，增至十倍后总质量仍几乎不变，故周期变化极小。", "+0.00270%"),
])
async def test_check_first_and_store_only_visible_answer(client, kind, prompt, params, question, wrong, expected):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, prompt)
    original, = await figures(client, node)
    assert original["spec"]["kind"] == kind
    target = {"id": original["id"], "revision": 2}
    state = dict(params=params, step=2, view={**VIEW, "x": .34112459})
    edited = (await change(client, route(node) + "/figures/" + target["id"], 1, "save", state=state)).json()
    requests = []

    class Provider:
        async def chat_stream(self, messages):
            requests.append(normalize_messages(messages))
            for char in wrong if len(requests) == 1 else "换个话题。":
                yield char

    app.dependency_overrides[get_llm_client] = Provider
    estimate = (await client.post(route(node) + "/context/estimate", json={
        "question": question, "figure": target, "figures": "auto",
    })).json()
    answer = await chat(client, node, question, figure=target)
    assert "event: done" in answer.text and "按本机核算" in answer.text and expected in answer.text
    assert len(requests) == 1
    latest = requests[0][-1]["content"]
    assert expected in latest and latest.endswith("\n\n" + question)
    assert ".34112459" not in str(requests) and target["id"] not in str(requests)
    user, saved = (await client.get(route(node) + "/messages")).json()[-2:]
    assert user["content"] == question and saved["context"]["used"] == estimate["used"]
    assert expected in saved["content"] and wrong not in saved["content"]
    assert await figures(client, node) == [edited]
    await chat(client, node, "换个话题", figures="off")
    assert "【本机按" not in str(requests[1])


@pytest.mark.parametrize("kind,question,reply,corrected", [
    ("solar", "质量对周期的影响", "地球约是太阳的三十三万分之一，调至十倍后约为三万分之一。", False),
    ("solar", "质量对周期的影响", "地球约为太阳的 1/3000000。", True),
    ("solar", "质量对周期的影响", "地球约为太阳的 1/3.3万。", False),
    ("gradient", "解释震荡", "当前学习率是1.5，曲率是2，倍率 1 − 1.5×2 = −2，故振荡发散。", False),
    ("gradient", "解释震荡", "当前倍率是 0.7。", True),
    ("gradient", "解释震荡", "学习率为 1.5，倍率是 -2。", False),
    ("gradient", "如果改成0.2，是否收敛？", "此时学习率为 0.2，倍率为 0.6。", False),
])
async def test_conservative_check(kind, question, reply, corrected):
    focus = sample(rate=1.5, curvature=2) if kind == "gradient" else sample("solar", earthMass=10)
    ins = ground(Instruction("test", "test", focus))

    async def chunks():
        yield reply[:5]
        yield reply[5:]

    result = "".join([c async for c in checked(chunks(), ins, question)])
    assert ("按本机核算" in result) == corrected
    if not corrected:
        assert result == reply


async def test_ordinary_stream_and_patch_unchanged():
    async def chunks():
        yield "第一段"
        yield "后续内容"

    patch = Instruction("原始提示", "图示参数", sample(), allow_patch=True)
    assert ground(patch) == patch
    for item in (None, patch, ground(Instruction("原始提示", "图示参数", sample()))):
        assert [c async for c in checked(chunks(), item, "这张图的含义")] == ["第一段", "后续内容"]
