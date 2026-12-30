"""先出图、后讲解。讲解断线、写错或被停止，都不能让已经画好的图消失。"""
import asyncio
import json
from copy import deepcopy
from unittest.mock import patch

import pytest

from app import deps
from app.deps import get_llm_client, get_model_profiles
from app.main import app
from domain.figure_specs import parse_body
from domain.model_json import read_object
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from domain.ports import LLMError
from services.draw_prompt import EXPLAIN, PROBES, drawing
from services.drawing_stream import DrawingStream
from services.tokens import CharTokenEstimator
from tests.figure_build import Model, built
from tests.http_helpers import new_region
from tests.test_figure_storage import CASE, SCENE, counts, illustrate, lesson, source
from tests.test_inline_figures import change, figures, key, route
from tests.test_mgl_machine import branching, example, finish

DRAWING = json.dumps(SCENE, ensure_ascii=False)[:-1]
STORY = ',"mel":' + json.dumps(CASE, ensure_ascii=False) + "}"


class Stream:
    """按给定的几段返回。遇到事件就等，遇到异常就抛。"""
    def __init__(self, *parts):
        self.parts = parts

    async def chat_stream(self, messages, json_output=False):
        for part in self.parts:
            if isinstance(part, asyncio.Event):
                await part.wait()
            elif isinstance(part, Exception):
                raise part
            else:
                yield part


async def start(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    return region["id"], node, await source(client, node, region["id"])


async def until_drawn(client, request_id):
    for _ in range(200):
        reply = await client.get("/api/v1/operations/" + request_id)
        if reply.status_code == 200 and reply.json().get("phase") == "drawn":
            return reply.json()
        await asyncio.sleep(.01)
    raise AssertionError("画面没有提前保存")


def test_prompts_stay_short():
    size = CharTokenEstimator().estimate
    assert size(drawing(need_logic=True, parts=True, count=None)) < 1400
    assert max(size(text) for text in (drawing(need_logic=True, parts=False, count=6), EXPLAIN, PROBES)) < 400


@pytest.mark.parametrize("width", [1, 7, 10_000])
def test_drawing_is_ready_as_soon_as_the_story_begins(width):
    text = json.dumps({**SCENE, "guide": '里面写着 "mel": 也不算'}, ensure_ascii=False)[:-1] + STORY
    reader, found = DrawingStream(), []
    for i in range(0, len(text), width):
        if ready := reader.feed(text[i:i + width]):
            found.append(ready)
    assert len(found) == 1 and read_object(found[0])["guide"].startswith("里面写着")
    assert "mel" not in read_object(found[0])


async def test_picture_is_visible_before_the_story_and_keeps_local_changes(client):
    region, node, body = await start(client)
    rest = asyncio.Event()
    task = asyncio.create_task(illustrate(client, node, body, Stream(DRAWING, STORY[:9], "", rest, STORY[9:])))
    state = await until_drawn(client, body["requestId"])
    early, = await figures(client, node)
    assert state["state"] == "committed" and state["resultId"] == early["id"] and "walk" not in early["spec"]
    # 讲解还没写完就先调了滑杆，补上讲解时要保留。
    path = route(node) + "/figures/" + early["id"]
    assert (await change(client, path, 1, "draft", state={"params": {"speed": 3}, "time": 1})).status_code == 200
    rest.set()
    done = await task
    assert done.status_code == 200, done.text
    final = done.json()
    assert final["id"] == early["id"] and final["state"]["params"] == {"speed": 3} and final["version"] == 2
    assert [s["result"] for s in final["spec"]["walk"]["steps"]] == [s["result"] for s in CASE["steps"]]
    assert await figures(client, node) == [final]


@pytest.mark.parametrize("ending", [LLMError("llm_connection", "断开了"), "", STORY[:60]])
async def test_broken_story_never_discards_the_picture(client, ending):
    region, node, body = await start(client)
    reply = await illustrate(client, node, body, Stream(DRAWING, STORY[:9], "", ending))
    assert reply.status_code == 200, reply.text
    assert "walk" not in reply.json()["spec"] and await counts() == [1, 1, 0]
    # 同一编号再来一次只取回结果，不再请求模型。
    assert (await illustrate(client, node, body, Stream())).json() == reply.json()


async def test_stopping_while_explaining_keeps_the_picture(client):
    region, node, body = await start(client)
    never = asyncio.Event()
    task = asyncio.create_task(illustrate(client, node, body, Stream(DRAWING, STORY[:9], "", never)))
    await until_drawn(client, body["requestId"])
    stopped = await client.post(f"/api/v1/operations/{body['requestId']}/cancel", json={"preventStart": True})
    assert stopped.json()["state"] == "committed"
    assert (await task).status_code == 409
    assert len(await figures(client, node)) == 1
    # 停下后不占着这条回答，马上可以补写。
    figure, = await figures(client, node)
    again = await lesson(client, route(node) + "/figures", figure, region, Model({"mel": CASE}))
    assert len(again["spec"]["walk"]["steps"]) == 3


async def test_nothing_is_saved_when_there_is_no_picture_and_the_log_has_no_content(client, tmp_path):
    region, node, body = await start(client)
    with patch.object(deps.settings, "update_platform", "mac"), patch.object(
            deps.settings, "model_settings_path", tmp_path / "model.json"):
        for answer in ({"supported": False}, {**SCENE, "objects": [{"type": "私密字样"}]}, '{"kind":"scene"'):
            reply = await illustrate(client, node, {**body, "requestId": key()}, Model(answer))
            assert reply.status_code == 502 and "可以再点一次" in reply.text, reply.text
        assert await counts() == [0, 0, 0]
        saved = await illustrate(client, node, {**body, "requestId": key()}, Model({**SCENE, "mel": CASE}))
    assert saved.status_code == 200, saved.text
    log = tmp_path / "figure-log.jsonl"
    rows = [json.loads(line) for line in log.read_text().splitlines()]
    assert [r["outcome"] for r in rows] == ["failed"] * 3 + ["complete"] and all(r.get("reason") for r in rows[:3])
    assert all(r["total"] >= 0 and r["model"] == "fixture" for r in rows) and "drawn" in rows[3]
    assert "私密字样" not in log.read_text() and SCENE["title"] not in log.read_text()
    assert log.stat().st_mode & 0o077 == 0


def test_only_the_bad_steps_are_left_out():
    story = deepcopy(CASE)
    story["steps"][1]["why"] = ""
    story["steps"][2].update(at="乱写", focus=["没有这个部件"])
    del story["steps"][0]["reject"], story["steps"][0]["clue"]
    told, _ = built({**SCENE, "mel": story})
    steps = told.spec["walk"]["steps"]
    assert told.state == "partial" and told.skipped == 1 and [s["title"] for s in steps] == ["观察原点", "经过两秒"]
    assert steps[1]["clue"] == steps[0]["result"] and steps[1]["at"] == 2 and steps[1]["focus"] == []
    assert parse_body(json.dumps(told.spec)) == told.spec


def test_small_mistakes_in_the_picture_are_fixed_and_counted():
    scene = deepcopy(SCENE)
    scene["controls"].append({"key": "idle", "label": "没用上", "min": 0, "max": 1, "initial": 0})
    scene["controls"].append({"key": "sin", "label": "角度", "min": 0, "max": 6, "initial": 1})
    scene["objects"][0].update(children=[{"type": "box", "name": "子部件", "pos": ["sin", 0, 0]}], glow=True)
    scene["objects"].append({"id": "marker", "type": "box", "rot": ["没有的量", 0, 0], "name": "重名"})
    told, fixes = built({**scene, "mel": CASE})
    spec = told.spec
    assert [c["key"] for c in spec["controls"]] == ["speed", "input_sin"] and fixes["去掉没用的滑杆"] == 1
    assert {"origin", "marker"} <= {o["id"] for o in spec["objects"]} and len(spec["objects"]) == 4
    assert parse_body(json.dumps(spec)) == spec


def test_unfinished_rules_still_play():
    data = example()
    story = finish(data)["narration"]
    data["logic"]["rules"] = [r for r in data["logic"]["rules"] if r["id"] == "move"]
    data["controls"] = []
    data["logic"]["rules"][0]["set"] = {"idx": "min(idx+1,length-1)"}
    told, fixes = built({**data, "mel": story})
    assert fixes["补停止条件"] and told.state == "complete" and told.spec["logic"]["rules"][0]["id"].startswith("auto")
    assert parse_body(json.dumps(told.spec)) == told.spec


def test_wrong_claims_are_blanked_instead_of_failing():
    data = branching()
    rows = {r["id"]: {"title": r["id"], "why": "按{mode}判断", "result": "{phase} > {after.phase}"} for r in data["logic"]["rules"]}
    told, _ = built({**data, "mel": {"given": "选择{mode}", "aim": "看方向", "rules": rows}})
    first = told.spec["narration"]["rules"]["first"]
    assert told.state == "complete" and ">" not in first["result"] and first["why"] == "按{mode}判断"


async def test_story_can_be_written_later_and_a_bad_one_changes_nothing(client):
    region, node, body = await start(client)
    first = (await illustrate(client, node, body, Model(SCENE))).json()
    assert "walk" not in first["spec"]
    base = route(node) + "/figures"
    bad = await lesson(client, base, first, region, Model({"mel": {"steps": []}}), ok=False)
    assert bad.status_code == 502 and await figures(client, node) == [first]
    model = Model({"mel": CASE})
    done = await lesson(client, base, first, region, model)
    assert model.calls[0]["figure"]["title"] == SCENE["title"] and "objects" in model.calls[0]["figure"]
    assert len(done["spec"]["walk"]["steps"]) == 3 and done["framework"] == first["framework"]
    assert (await lesson(client, base, done, region, Model({}), "probes", ok=False)).status_code == 422


async def test_rebuild_replaces_only_with_runnable_rules(client):
    region, node, body = await start(client)
    first = (await illustrate(client, node, body, Model({**SCENE, "mel": CASE}))).json()
    base = route(node) + "/figures"
    still = await lesson(client, base, first, region, Model({**SCENE, "mel": CASE}), "rebuild", ok=False)
    assert still.status_code == 502 and await figures(client, node) == [first]
    data = example(True)
    data["mel"] = finish(data)["narration"]
    changed = await lesson(client, base, first, region, Model(data), "rebuild")
    assert changed["spec"]["logic"] and changed["version"] == 2 and changed["id"] == first["id"]


async def test_existing_practice_is_linked_only_when_asked(client):
    region, node, body = await start(client)
    items = [{"topic": "位移", "mode": "巩固", "prompt": f"小车每秒前进1米，从原点出发，{n}秒后在哪里？", "clue": "每秒前进1米",
              "answer": {"text": f"{n}米", "why": "速度与时间相乘。"},
              "others": [{"text": "原点", "why": "没有计入经过的时间。"}, {"text": f"{n + 9}米", "why": "多算了几秒。"}]} for n in range(2, 7)]
    trace = [[0, ["origin"], "从原点出发", "起点的横坐标为零", "从原点每秒前进1米", ["非零偏移", "题目说从原点出发"]],
             [1, ["marker"], "每秒前进1米", "速度乘一秒得到位移", "一秒后在1米处", ["停在原点", "一秒后已经前进"]],
             [2, ["marker"], "1米处", "再走一秒累加同样距离", "2米", ["仍在1米", "第二秒还在前进"]]]
    route_ = {"q": 1, "view": 0, "input": items[0]["prompt"], "answer": "2米", "mistakes": [],
              "trace": [[[s[0], s[1]], *s[2:]] for s in trace]}
    model = Model({"title": "位移", "items": items}, {**SCENE, "mel": CASE}, {"routes": []}, {"routes": [route_]})
    offline = ModelProfiles.single(ModelSettings("openai", "fixture", "http://127.0.0.1:1"))
    with patch.dict(app.dependency_overrides, {get_llm_client: lambda: model, get_model_profiles: lambda: offline}):
        made = await client.post(f"/api/v1/nodes/{node}/practices", json={**body, "requestId": key()})
    assert made.status_code == 200, made.text
    figure = (await illustrate(client, node, body, model)).json()
    assert "exercises" not in model.calls[1] and "views" not in model.calls[1]
    base = route(node) + "/figures"
    empty = await lesson(client, base, figure, region, model, "paths", ok=False)
    assert empty.status_code == 502 and "没有变化" in empty.text
    linked = await lesson(client, base, figure, region, model, "paths")
    assert linked == figure and model.calls[3]["exercises"][0]["q"] == 1
    cases = await client.get(f"/api/v1/nodes/{node}/practices/{made.json()['id']}/cases?regionId={region}")
    assert [c["question"] for c in cases.json()] == [0], cases.text


async def test_nothing_extra_is_sent_with_the_first_request(client):
    region, node, body = await start(client)
    model = Model({**SCENE, "mel": CASE})
    assert (await illustrate(client, node, body, model)).status_code == 200
    assert set(model.calls[0]) == {"history", "target"} and len(model.calls) == 1
    assert "routes" not in model.prompts[0] and "companions" not in model.prompts[0]
