"""真实接口使用合成模型，验证轨迹的时序、状态、隔离与恢复。"""
from copy import deepcopy
import json
from unittest.mock import patch

import pytest

from app.main import app
from domain.figure_specs import parse_body
from domain.machine import execute, make_walk
from services.diagram_names import bind_names
from services.diagram_bundle import trace_steps
from tests.figure_build import Model, built, compiled
from tests.http_helpers import ask
from tests.test_capsules import new_capsule
from tests.test_figure_storage import illustrate
from tests.test_inline_figures import key, response, figures


def trajectory():
    return dict(kind="chart", title="迭代观察", goal="观察增减", guide="改变系数",
                controls=[dict(key="rate", label="系数", min=0.1, max=2.5, step=0.1, initial=0.5)],
                review="检查初值和每轮的变化", logic=dict(trace="x", steps=6, state={"x":4},
                derive={"delta":"-rate*x"}, update={"x":"x+delta"}),
                mel=dict(given="起点4，系数{rate}",aim="观察变化",rules={
                    name:dict(title=name,clue="状态为{x}",why="按系数{rate}更新",result="结果{after.x}",
                              otherwise="系数改变时方向可能改变") for name in ("update","finish")}))


async def test_original_capsule_route_controls_recompute_and_load(client):
    item = await new_capsule(client)
    node = item["id"]
    with patch.dict(app.dependency_overrides):
        response(r"每次更新 \(x_{k+1}=(1-\eta)x_k\)。")
        answer = await ask(client,node,"对 f(x)=x²/2，从 x=4 开始做 6 次梯度下降。")
    body = dict(requestId=key(),messageId=answer["id"],revision=answer["revision"],
                regionId=item["regionId"],modelVersion=0)
    data = trajectory()
    data["logic"]["steps"] = 7

    class Compact(Model):
        async def chat_stream(self, messages, json_output=False):
            assert "做成 6 步" in messages[0]["content"] and "objects" not in messages[0]["content"]
            async for part in super().chat_stream(messages, json_output):
                yield part

    model = Compact(data)
    saved = await illustrate(client,node,body,model)
    assert saved.status_code == 200, saved.text
    spec = saved.json()["spec"]
    assert spec["values"] == [4,2,1,.5,.25,.125,.0625]
    assert len(model.calls) == 1 and (await figures(client,node))[0]["spec"] == spec
    for rate, x in [(0.5,.0625),(1,0),(1.5,.0625),(2,4),(2.5,45.5625)]:
        frames = execute(spec["logic"], {"rate": rate})
        assert len(frames) == 7 and frames[-1][1]["x"] == x
        walk = make_walk(spec,spec["narration"],spec["walk"]["review"],{"rate":rate})
        assert walk["steps"][-1]["focus"] == [6]
        assert walk["steps"][-1]["result"] == "结果"+format(x,".7g") and spec["walk"]["skipped"] == 0
    changed = deepcopy(spec)
    changed["values"][1] = 123
    assert parse_body(json.dumps(changed)) == spec


def test_reserved_identifiers_are_bound_but_calls_and_prose_keep_their_meaning():
    data = trajectory()
    data["logic"] = dict(trace="n", state={"n":2}, steps=4,
                         derive={"step":"step(1,n)+tanh(rate)"}, update={"n":"n+step"})
    for rule in data["mel"]["rules"].values():
        rule.update(clue="第{tick}轮，n={n}", result="新值{after.n}，增量{step}")
    spec = compiled(data)
    assert spec["logic"]["trace"] == "input_n"
    assert spec["logic"]["derive"]["input_step"] == "step(1,input_n)+tanh(rate)"
    assert spec["walk"]["steps"][0]["clue"] == "第0轮，n=2"
    assert spec["values"][1] == pytest.approx(3.462117157)
    assert parse_body(json.dumps(spec)) == spec
    assert data["logic"]["state"] == {"n":2}


def test_clashing_or_invalid_names_are_replaced_and_bad_counts_rejected():
    # 重复实体里的 i 仍是序号，撞名的状态另取名字。
    drawing, mel = bind_names(dict(logic={"state":{"i":0}},objects=[{"count":4,"pos":["i",0,0]}]),{"given":"{i}"})
    assert drawing["logic"]["state"] == {"input_i":0} and drawing["objects"][0]["pos"] == ["i",0,0]
    assert mel["given"] == "{input_i}"
    data = trajectory()
    data["logic"]["state"]["constructor"] = 0
    assert "input_constructor" in compiled(data)["logic"]["state"]
    for count in [0, 32, 2.5, True]:
        data = trajectory()
        data["logic"]["steps"] = count
        with pytest.raises(ValueError):
            compiled(data)
    assert trace_steps("初值 2，迭代 8 轮") == 8
    assert trace_steps("画三维空间模型，初值 2，迭代 8 轮") is None
    assert trace_steps("从初值迭代 6 次和 9 次") is None
