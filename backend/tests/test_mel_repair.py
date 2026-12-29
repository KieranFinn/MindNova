"""合成模型走正式图解入口，不联网。"""
import json
from copy import deepcopy
from unittest.mock import patch

import pytest

from app import deps
from app.main import app
from domain.figure_specs import parse_body
from domain.machine import make_walk
from services.answer_context import Material
from services.answer_illustration import _assemble
from services.diagram_bundle import requires_logic
from services.mel_repair import ReasonIssue
from tests.http_helpers import ask, new_region
from tests.test_figure_storage import CASE, SCENE, counts, illustrate, source
from tests.test_inline_figures import key, response
from tests.test_mgl_machine import example, finish
from tests.test_rule_repair import Model


def fixed():
    return {**deepcopy(SCENE), "review": "核对位移与经过的时间", "mel": deepcopy(CASE)}


@pytest.mark.parametrize("question,answer,required", [
    ("从初值开始", r"\(x_{k+1}=(1-\eta)x_k\)", True),
    ("给初值做迭代6次", "", True),
    ("计算存量", "s[n+1] = s[n] * rate", True),
    ("只画一张静态关系图", "x_{t+1}=2x_t", False),
    ("接口与类的关系", "版本迭代和历史记录", False),
    ("产品迭代过程", "每轮更新工作状态", False),
    ("比较两年的数据", "A组两年分别为6和8", False),
])
def test_route_uses_only_current_turn(question, answer, required):
    assert requires_logic(Material(question, answer, "", "", None, (("迭代6次", "a[n+1]=0"),))) is required


def test_only_same_level_reason_is_accepted_and_roundtrips():
    data = fixed()
    row = data["mel"]["steps"][2]
    original = row.pop("why")
    row["reason"] = " \t连续两秒都以\r\n相同速度前进 "
    spec = _assemble(data, "", None, False, {})[1].spec
    assert spec["walk"]["steps"][2]["why"].replace(" ", "") == original
    assert "why" not in row and parse_body(json.dumps(spec)) == spec
    del row["reason"]
    with pytest.raises(ReasonIssue, match="第 3 步缺少选择理由"):
        _assemble(data, "", None, False, {})


def test_multiple_math_comparisons_are_not_confused_with_markup():
    data = fixed()
    row = data["mel"]["steps"][2]
    row["why"] = "当0<a<1且b>2时，两个判断都成立"
    spec = _assemble(data, "", None, False, {})[1].spec
    assert spec["walk"]["steps"][2]["why"] == "当0 < a<1且b>2时，两个判断都成立"
    row["why"] = '当0<a href="file">示例</a>时'
    with pytest.raises(ReasonIssue, match="禁用字符"):
        _assemble(data, "", None, False, {})


@pytest.mark.parametrize("why,hint", [
    ("  \n", "缺少"), (["无法确定"], "纯文本"), ("甲"*181, "超过 180"),
    ("<b>不要标记</b>", "禁用字符"), ("内容\u202e不应通过", "禁用字符"),
    ("沿连线进入下一步", "没有具体依据"),
])
def test_reason_checks_preserved(why, hint):
    data = fixed()
    data["mel"]["steps"][2]["why"] = why
    with pytest.raises(ReasonIssue, match=hint):
        _assemble(data, "", None, False, {})


async def test_only_missing_reasons_are_repaired_and_retained_once(client, tmp_path):
    area = await new_region(client)
    node = area["rootNodeId"]
    body = await source(client, node, area["id"])
    data = fixed()
    rows = data["mel"]["steps"]
    correction = {"reasons": {str(i+1): rows[i].pop("why") for i in (0, 2)}}
    rows[2]["why"] = "PRIVATE_TOKEN"*20
    model = Model(data, correction)
    with patch.object(deps.settings, "update_platform", "mac"), patch.object(
            deps.settings, "model_settings_path", tmp_path / "model.json"):
        first = await illustrate(client, node, body, model)
        assert first.status_code >= 400 and "只补讲解理由" in first.text
        assert len(model.calls) == 1 and await counts() == [0,0,0]
        content = (tmp_path / "last-mgl-failure.json").read_text()
        report = json.loads(content)
        assert report["stage"] == "mel.steps" and [i["position"] for i in report["fields"]] == [1,3]
        assert "PRIVATE_TOKEN" not in content and rows[1]["why"] not in content
        assert (await illustrate(client, node, body, model)).status_code >= 400 and len(model.calls) == 1
        retry = dict(body, requestId=key())
        success = await illustrate(client, node, retry, model)
        assert success.status_code == 200, success.text
        info = model.calls[1]
        assert set(info) == {"given","aim","dynamic","items"} and set(info["items"]) == {"1","3"}
        assert "PRIVATE_TOKEN" not in json.dumps(info)
        spec = success.json()["spec"]
        assert spec["walk"]["steps"] == CASE["steps"]
        assert parse_body(json.dumps(spec)) == spec
        assert (await illustrate(client, node, retry, model)).json() == success.json()
        assert len(model.calls) == 2 and (await counts())[0] == 1


@pytest.mark.parametrize("patch_data", [
    {"reasons":{"3":"真实理由不可越权"}, "controls":[]},
    {"reasons":{"1":"不能换掉已有理由"}},
    {"reasons":{"3":"<script>unsafe</script>"}},
])
async def test_patch_cannot_overwrite_the_drawing_or_change_other_steps(client, patch_data):
    area = await new_region(client)
    node = area["rootNodeId"]
    body = await source(client, node, area["id"])
    data = fixed()
    del data["mel"]["steps"][2]["why"]
    model = Model(data, patch_data)
    for _ in range(2):
        assert (await illustrate(client, node, dict(body, requestId=key()), model)).status_code >= 400
    assert len(model.calls) == 2 and await counts() == [0,0,0]


async def test_dynamic_rule_repair_uses_mel_order_not_logic_order(client):
    area = await new_region(client)
    node = area["rootNodeId"]
    body = await source(client, node, area["id"])
    data = example(True)
    data["mel"] = finish(data)["narration"]
    rules = data["mel"]["rules"]
    data["mel"]["rules"] = dict(reversed(rules.items()))
    reason = rules["move"].pop("why")
    model = Model(data, {"reasons":{"1":reason}})
    first = await illustrate(client, node, body, model)
    assert "只补讲解理由" in first.text
    second = await illustrate(client, node, dict(body, requestId=key()), model)
    assert second.status_code == 200, second.text
    assert model.calls[1]["items"]["1"]["update"] == {"pos":"pos+1"}
    assert second.json()["spec"]["narration"]["rules"]["move"]["why"] == reason


async def test_iteration_needs_executable_rules_and_recomputes_on_rate_change(client):
    area = await new_region(client)
    node = area["rootNodeId"]
    with patch.dict(app.dependency_overrides):
        response(r"按 \(x_{k+1}=(1-\eta)x_k\) 更新，比较六轮后的位置。")
        answer = await ask(client, node, "对 f(x)=x²/2，从 x=4 开始，比较不同学习率。")
    body = dict(requestId=key(), regionId=area["id"], messageId=answer["id"],
                revision=answer["revision"], modelVersion=0)
    data = example(True)
    data["controls"] = [dict(key="rate", label="学习率", min=0.1, max=2.5, step=0.1, initial=0.5)]
    data["logic"] = dict(state={"pos":4}, rules=[
        dict(id="finish", when="tick>=6", stop=True),
        dict(id="update", set={"pos":"(1-rate)*pos"})])
    data["mel"] = dict(given="从4开始，学习率{rate}", aim="观察每轮更新",
                       rules={rid:dict(title=rid, clue="位置{pos}，已做{tick}轮",
                                       why="已完成{tick}轮，对照设定的轮数", result="位置为{after.pos}",
                                       otherwise="未满六轮才继续", focus=["ball"])
                              for rid in ("finish", "update")})
    class Checked(Model):
        async def chat_stream(self, messages, json_output=False):
            assert "必须包含 logic 和 mel.rules" in messages[0]["content"]
            assert "沿用同一对象" not in messages[0]["content"]
            async for chunk in super().chat_stream(messages, json_output):
                yield chunk

    model = Checked(fixed(), data)
    rejected = await illustrate(client, node, body, model)
    assert rejected.status_code >= 400 and "固定演示" in rejected.text and len(model.calls) == 1
    result = await illustrate(client, node, dict(body, requestId=key()), model)
    assert result.status_code == 200, result.text
    spec = result.json()["spec"]
    assert spec["walk"]["steps"][-1]["result"] == "位置为0.0625"
    walk = make_walk(spec, spec["narration"], spec["walk"]["review"], {"rate":2.5})
    assert [s["result"] for s in walk["steps"][:-1]] == [
        "位置为-6","位置为9","位置为-13.5","位置为20.25","位置为-30.375","位置为45.5625"]
    assert len(model.calls) == 2
