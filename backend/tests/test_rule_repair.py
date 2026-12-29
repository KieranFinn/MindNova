"""只用隔离数据库和模拟传输，核对图解编译、按次修复与失败保护。"""
import json
from copy import deepcopy
from unittest.mock import patch

import pytest

from app import deps
from domain.figure_specs import parse_body
from domain.machine import MachineBlocked, execute, normalize_logic
from services.drafts import Drafts
from services.machine_prompt import LOGIC
from tests.http_helpers import new_region
from tests.test_figure_storage import counts, illustrate, source
from tests.test_inline_figures import key
from tests.test_mgl_machine import example, finish


def test_prompt_example_is_an_executable_program():
    raw, _ = json.JSONDecoder().raw_decode(LOGIC.split("logic 最小完整示例 ")[1])
    assert [name for name, _, _ in execute(normalize_logic(raw, []), {})] == ["advance"]*3 + ["finish"]


@pytest.mark.parametrize("update", [{}, {"flag":1}, {"pos":"pos"}])
def test_only_proven_guarded_sink_becomes_terminal(update):
    data = example(True)
    data["controls"][0].update(max=6, initial=3)
    raw = data["logic"]
    raw.update(state={"pos":0,"flag":0}, derive={"left":"limit-pos"}, rules=[
        dict(id="one", when="left<=0", set=update),
        dict(id="two", when="left>0", set={"pos":"pos+1"})])
    original = deepcopy(raw)
    spec = finish(data)
    assert raw == original
    assert parse_body(json.dumps(spec)) == spec
    assert [r["stop"] for r in spec["logic"]["rules"]] == [True, False]
    for n in range(7):
        events = execute(spec["logic"], {"limit":n})
        assert [r[0] for r in events] == ["two"]*n + ["one"]
        assert events[-1][-1]["pos"] == n
    with pytest.raises(MachineBlocked, match="缺少停止"):
        normalize_logic(raw, data["controls"], stored=True)


@pytest.mark.parametrize("extra", [
    [dict(id="end", when="pos>=3",set={"pos":0})],
    [dict(id="end", when="tick>=3",set={"flag":1})],
    [dict(id="end", when="pos>=3",set={"flag":"flag+1"})],
    [dict(id="end", when="pos>=3"), dict(id="halt", when="pos>=3")],
    [dict(id="end", set={"flag":1})],
    [dict(id="end", when="pos>=3", set={"flag":1}), dict(id="reset", when="ready",set={"pos":0})],
])
def test_no_inference_from_names_cycles_ambiguous_or_time_dependent_guards(extra):
    raw = dict(state={"pos":0,"flag":0}, derive={"ready":"flag==1"},
               rules=[dict(id="step",when="pos<3",set={"pos":"pos+1"}), *extra])
    with pytest.raises(MachineBlocked) as err:
        normalize_logic(raw, [])
    assert err.value.kind == "missing_stop"
    assert err.value.details["stage"] == "compile"


class Model:
    def __init__(self, *answers):
        self.answers = iter(answers)
        self.calls = []

    async def chat_stream(self, messages, json_output=False):
        self.calls.append(json.loads(messages[1]["content"]))
        yield json.dumps(next(self.answers), ensure_ascii=False)


def incomplete():
    data = example(True)
    data["mel"] = finish(data)["narration"]
    lesson = data["mel"]["rules"].pop("end")
    data["logic"]["rules"].pop(0)
    data["logic"]["rules"][0]["when"] = "pos<limit"
    return data, dict(terminal=dict(id="end", when="pos>=limit"), lesson=lesson)


async def test_only_second_click_can_request_a_small_validated_patch(client, tmp_path):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client, node, region["id"])
    data, correction = incomplete()
    fake = Model(data, correction)
    with patch.object(deps.settings, "update_platform", "mac"), patch.object(deps.settings, "model_settings_path", tmp_path/"model.json"):
        first = await illustrate(client, node, body, fake)
        assert first.status_code >= 400 and "只修规则" in first.text, first.text
        assert len(fake.calls) == 1 and await counts() == [0,0,0]
        report = json.loads((tmp_path/"last-mgl-failure.json").read_text())
        assert report["stage"] == "compile" and report["kind"] == "missing_stop"
        assert report["steps"] == [] and report["logic"]["rules"][0]["id"] == "move"
        assert all(k not in report for k in ("target","mel","objects","history"))
        assert (await illustrate(client, node, body, fake)).status_code >= 400 and len(fake.calls) == 1
        retry = dict(body, requestId=key())
        saved = await illustrate(client, node, retry, fake)
        assert saved.status_code == 200, saved.text
        assert len(fake.calls) == 2 and "target" in fake.calls[0] and "target" not in fake.calls[1]
        assert fake.calls[1]["objects"] == ["ball"] and "history" not in fake.calls[1]
        result = saved.json()["spec"]
        assert result["narration"]["rules"]["move"] == data["mel"]["rules"]["move"]
        assert result["walk"]["steps"][-1]["title"] == "end"
        assert parse_body(json.dumps(result)) == result
        assert (await illustrate(client, node, retry, fake)).json() == saved.json() and len(fake.calls) == 2


async def test_patch_existing_guards_without_replacing_geometry_or_story(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client, node, region["id"])
    data = example(True)
    data["mel"] = finish(data)["narration"]
    data["logic"]["rules"][0] = dict(id="end", when="tick>=limit")
    fake = Model(data, {"stopIds":["end"]})
    assert (await illustrate(client, node, body, fake)).status_code >= 400
    saved = await illustrate(client, node, dict(body, requestId=key()), fake)
    assert saved.status_code == 200, saved.text
    assert saved.json()["spec"]["logic"]["rules"][0]["stop"]
    assert len(fake.calls) == 2 and "logic" in fake.calls[1]


async def test_untrusted_patch_cannot_change_control_or_trigger_more_calls(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client, node, region["id"])
    data, patch_data = incomplete()
    fake = Model(data, {**patch_data,"controls":[]})
    for _ in range(2):
        assert (await illustrate(client, node, dict(body, requestId=key()), fake)).status_code >= 400
    assert len(fake.calls)==2 and await counts()==[0,0,0]


async def test_expired_draft_is_never_reused(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client, node, region["id"])
    now = 0
    data, _ = incomplete()
    valid = example(True)
    valid["mel"] = finish(valid)["narration"]
    fake = Model(data, valid)
    with patch.object(deps, "rule_repairs", Drafts(lambda: now)):
        assert (await illustrate(client, node, body, fake)).status_code >= 400
        now = 901
        assert (await illustrate(client, node, dict(body, requestId=key()), fake)).status_code == 200
    assert all("target" in call for call in fake.calls)


async def test_single_click_restores_existing_implicit_end_without_api_retry(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client, node, region["id"])
    raw = example(True)
    raw["mel"] = finish(raw)["narration"]
    raw["logic"]["state"]["flag"] = 0
    raw["logic"]["rules"][0] = dict(id="end",when="pos>=limit", set={"flag":1}, stop=False)
    model = Model(raw)
    result = await illustrate(client, node, body, model)
    assert result.status_code == 200, result.text
    spec = result.json()["spec"]
    assert spec["logic"]["rules"][0]["stop"] and spec["walk"]["steps"][-1]["title"] == "end"
    assert len(model.calls) == 1 and (await counts())[0] == 1


def test_chart_and_flow_use_the_same_inference_and_keep_mel_ids():
    from services.answer_illustration import _assemble
    for kind in ("chart","flow"):
        data = example()
        data["kind"] = kind
        data["logic"] = dict(state={"idx":0}, rules=[
            dict(id="mark",when="idx>=limit"),
            dict(id="scan",when="idx<limit",set={"idx":"idx+1"})])
        if kind == "chart":
            data["logic"]["series"] = [1,3,6,8]
            data["logic"]["markers"] = {"idx":"位置"}
            data["controls"][0].update(max=3, initial=2)
        else:
            data.update(nodes=["观察","完成"], edges=[[0,1]])
            data["logic"]["rules"][0]["node"] = 1
            data["logic"]["rules"][1]["node"] = 0
        data["mel"] = dict(given="输入{limit}", aim="定位", rules={
            name:dict(title=name,clue="当前位置{idx}",why="对照{limit}",result="位置{after.idx}",otherwise="条件不符")
            for name in ("mark","scan")})
        result = _assemble(data,"",None,False,{})[1].spec
        assert result["walk"]["steps"][-1]["title"] == "mark"
        assert parse_body(json.dumps(result)) == result


def test_bad_raw_formula_is_not_written_into_diagnostics():
    marker = "PRIVATE_TEXT_SHOULD_NOT_BE_RETAINED"
    with pytest.raises(MachineBlocked) as err:
        normalize_logic(dict(state={},rules=[dict(id="end",when=marker,stop=True)]), [])
    assert err.value.details["stage"] == "compile" and err.value.details["logic"] == {}
    assert marker not in json.dumps(err.value.details)
