"""当前图的读数由已校验的公式算出。只给用户本轮选中的图，不跨轮转发现场。"""
import json
import math
import sqlite3
from contextlib import closing

import pytest

from app.deps import get_llm_client
from app.main import app
from domain.casewalk import normalize_walk
from domain.experiment import parameters, readings
from domain.figure_review import initial
from domain.figures import Figure
from infra.llm_client import normalize_messages
from services.figure_prompt import for_focus
from tests.graphics_examples import explanation, quantitative
from tests.http_helpers import new_region
from tests.test_inline_figures import VIEW, change, chat, fence, figures, illustrate, route


def sample(kind="gradient", **params):
    model = initial(quantitative(kind), "").spec
    return Figure("private", "scope", 1, 1, model, {"params": params, "step": 60, "time": 2}, ())


def outputs(figure):
    values = parameters(figure.spec, figure.state)
    return {row["label"]: row["value"] for row in readings(figure.spec, figure.state, values)}


@pytest.mark.parametrize("rate,x0,regime", [
    (.25, -3, "单调收敛"), (.5, 4, "一步到达"), (.75, -3, "振荡收敛"),
    (1, 4, "等幅振荡"), (1.5, 4, "振荡发散"), (2, 0, "已在最低点"),
])
def test_convergence(rate, x0, regime):
    fig = sample(rate=rate, x0=x0, curvature=2)
    data = outputs(fig)
    assert data["每一步的倍率"] == 1-2*rate
    x2 = data["横坐标"]
    assert x2 == x0*(1-2*rate)**2
    fig.state.update(time=1)
    x1 = outputs(fig)["横坐标"]
    if x0 == 0:
        assert x1 == x2 == 0 and regime == "已在最低点"
    elif x1 == 0:
        assert x2 == 0 and regime == "一步到达"
    elif x1*x0 > 0:
        assert abs(x2) < abs(x1) < abs(x0) and regime == "单调收敛"
    else:
        assert x1*x2 < 0
        assert regime == ("振荡收敛" if abs(x2) < abs(x1) else "等幅振荡" if abs(x2) == abs(x1) else "振荡发散")


@pytest.mark.parametrize("factor", [.5, 1, 1.1, 1.35])
def test_quantities_match_analytical_reference(factor):
    periods = []
    for mass in (100, 10, 1):
        data = outputs(sample("solar", earthMass=mass, velocity=factor))
        ratio = 5.97 / 1989000
        mu = 887.128 * (1 + mass * ratio)
        start = .98331
        v = factor * math.sqrt(887.128 * (1 + ratio) * (2/start-1))
        energy = v*v/2 - mu/start
        axis = -mu/(2*energy)
        assert data["周期"] == pytest.approx(365.257 * axis**1.5 * math.sqrt((1+ratio)/(1+mass*ratio)))
        if mass == 10:
            assert data["总质量变化"] == pytest.approx(.00270, abs=.000005)
            assert data["相对质量"] == pytest.approx(3.0015e-5, rel=.00005)
        periods.append(data["周期"])
    assert 100 < periods[0] < periods[1] < periods[2] < 1e5
    if factor == 1:
        assert periods[2] == pytest.approx(365.257, abs=.005)


def test_formula_readings_match_parameters_and_current_time():
    assert outputs(sample("fourier", terms=7))["谐波次数"] == 13
    assert outputs(sample("fourier", terms=3, frequency=1.5))["谐波频率"] == 7.5
    activation = outputs(sample("neural", input=0, bias=-1))
    assert [activation["激活" + part] for part in "一二三"] == [0, .25, 0]
    assert outputs(sample("network")) == {}
    fig = sample(rate=1.5, curvature=2)
    fig.state.update(step=999999, time=2)
    assert outputs(fig)["横坐标"] == 16
    fig.state.update(time=1)
    assert outputs(fig)["横坐标"] == -8


def test_missing_or_undefined_readings_are_not_invented():
    plan = quantitative("function")
    plan["readings"].append(dict(label="不可计算", value="1/(t-2)"))
    fig = Figure("id", "node", 1, 1, initial(plan, "").spec, {"time": 2}, ())
    data = json.loads(for_focus("解释位置变化", fig).text.splitlines()[1])
    assert data["outputs"] == [{"label": "横坐标", "value": math.sin(2), "unit": ""}]
    plan["readings"].clear()
    fig = Figure("id", "node", 1, 1, initial(plan, "").spec, {"time": 2}, ())
    assert "outputs" not in json.loads(for_focus("解释位置变化", fig).text.splitlines()[1])


@pytest.mark.parametrize("kind,params,question,reply", [
    ("gradient", dict(rate=1.5, curvature=2, x0=4), "为什么现在出现了震荡？", "倍率是 −2，位置为 16，振荡发散。"),
    ("solar", dict(earthMass=10, velocity=1.1), "为什么这次质量改变对公转周期影响小？", "总质量仅增加约 0.00270%。"),
])
async def test_prompt_current_measurements_and_saved_visible_answer(client, tmp_path, kind, params, question, reply):
    region = await new_region(client)
    node = region["rootNodeId"]
    original = await illustrate(client, region, kind)
    # 换成改造前保存的完整讲解，每步带着「为什么不选别的」，旧图要照样能对照和追问。
    full = {**explanation(kind), "changes": [], "review": "已核对原点位置、两次采样和位移的单位。", "baseline": original["spec"]["walk"]["baseline"]}
    spec = {**original["spec"], "walk": normalize_walk(original["spec"], full)}
    with closing(sqlite3.connect(tmp_path / "api.db")) as db, db:
        db.execute("UPDATE inline_figures SET spec = ? WHERE id = ?", (json.dumps(spec), original["id"]))
    target = {"id": original["id"], "revision": 2}
    tour = dict(mode="guide", path=[0, 1, 2], index=1, elapsed=.5, scripted=True, manual=False, compare=0)
    state = dict(params=params, step=60, time=2, view={**VIEW, "x": .34112459, "selected": 1.0}, tour=tour)
    edited = (await change(client, route(node) + "/figures/" + target["id"], 1, "draft", state=state)).json()
    requests = []

    class Provider:
        async def chat_stream(self, messages):
            requests.append(normalize_messages(messages))
            for char in reply if len(requests) == 1 else "换个话题。":
                yield char

    app.dependency_overrides[get_llm_client] = Provider
    estimate = (await client.post(route(node) + "/context/estimate", json={
        "question": question, "figure": target, "figures": "auto",
    })).json()
    answer = await chat(client, node, question, figure=target)
    assert "event: done" in answer.text and len(requests) == 1
    events = [json.loads(line[6:]) for line in answer.text.splitlines() if line.startswith("data: ")]
    assert "".join(event.get("text", "") for event in events) == reply
    assert requests[0][-1]["content"] == question
    payload, = [json.loads(line) for line in requests[0][0]["content"].splitlines() if '"outputs":' in line]
    assert {key: payload["current"][key] for key in params} == params
    assert {x["label"]: x["value"] for x in payload["outputs"]} == outputs(sample(kind, **params))
    assert payload["selected"] == {"id": "marker", "name": "标记点"}
    assert payload["visited"] == ["参考点", "第一次采样"] and payload["next"] == "再次采样"
    assert payload["compared"] == payload["currentLesson"]["reject"][0]
    assert ".34112459" not in str(requests) and target["id"] not in str(requests)
    assert "programs" not in payload and "objects" not in payload
    user, saved = (await client.get(route(node) + "/messages")).json()[-2:]
    assert user["content"] == question and saved["context"]["used"] == estimate["used"]
    assert saved["content"] == reply and await figures(client, node) == [edited]
    await chat(client, node, "换个话题", figures="off")
    assert len(requests) == 2 and '"outputs":' not in str(requests[1]) and '"compared":' not in str(requests[1])


@pytest.mark.parametrize("kind,question,reply", [
    ("solar", "质量对周期的影响", "地球约是太阳的三十三万分之一，调至十倍后约为三万分之一。"),
    ("solar", "质量对周期的影响", "地球约为太阳的 1/3000000。"),
    ("solar", "质量对周期的影响", "地球约为太阳的 1/3.3万。"),
    ("gradient", "解释震荡", "当前学习率是1.5，曲率是2，倍率 1 − 1.5×2 = −2，故振荡发散。"),
    ("gradient", "解释震荡", "当前倍率是 0.7。"),
    ("gradient", "解释震荡", "学习率为 1.5，倍率是 -2。"),
    ("gradient", "如果改成0.2，是否收敛？", "此时学习率为 0.2，倍率为 0.6。"),
])
async def test_model_claim_never_changes_calculated_outputs(client, kind, question, reply):
    region = await new_region(client)
    node = region["rootNodeId"]
    record = await illustrate(client, region, kind)
    params = dict(rate=1.5, curvature=2) if kind == "gradient" else dict(earthMass=10)
    state = {"time": 2, "params": params}
    path = route(node) + "/figures/" + record["id"]
    edited = (await change(client, path, 1, "draft", state=state)).json()
    requests = []

    class Chunks:
        async def chat_stream(self, messages):
            requests.append(normalize_messages(messages))
            yield reply[:5]
            yield reply[5:]
            yield fence("patch", params={"rate": .2} if kind == "gradient" else {"earthMass": 1})

    app.dependency_overrides[get_llm_client] = Chunks
    result = await chat(client, node, question, figure={"id": record["id"], "revision": 2})
    assert "event: done" in result.text and await figures(client, node) == [edited]
    system = requests[0][0]["content"]
    assert "可改键为" not in system
    payload, = [json.loads(line) for line in system.splitlines() if '"outputs":' in line]
    source = {row["label"]: row["value"] for row in payload["outputs"]}
    if kind == "gradient":
        assert source["每一步的倍率"] == -2 and source["横坐标"] == 16
    else:
        assert source["相对质量"] == pytest.approx(3.0015e-5, rel=.00005)
    assert (await client.get(route(node) + "/messages")).json()[-1]["content"].startswith(reply)
