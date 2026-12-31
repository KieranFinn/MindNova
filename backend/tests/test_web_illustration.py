import asyncio
import json
from unittest.mock import patch
from uuid import uuid4

from app.deps import get_llm_client, get_model_profiles
from app.main import app
from domain.illustration_run import usage
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from services.answer_context import AnswerModel, Material
from services.web_illustration import web_request
from tests.test_intent import start

HTML = '<!doctype html><html><body><script>Studio.quickSort({values:[3,1,2]})</script></body></html>'


def key():
    return str(uuid4())


def test_studio_routes_use_topic_and_respect_2d():
    profile = ModelProfiles.single(ModelSettings("openai", "fixture", "http://127.0.0.1:1")).chat
    model = AnswerModel(profile, Studio(), lambda: None, lambda _: None)

    def prompt(question):
        material = Material(question, "剖面示意", "", "", None, ())
        return web_request(material, model)[0]["content"]

    assert "Studio.shield" in prompt("为什么在砂—黏土界面，土舱压力不能代表开挖面稳定？")
    assert "Studio.scene" in prompt("盾构机怎么推进？")
    assert "Studio.plot" in prompt("二维展示盾构机的推进过程")
    assert "Studio.plot" in prompt("梯度下降")
    assert "stepMs" in prompt("快速排序") and "totalMs" in prompt("快速排序")
    assert "actions:" in prompt("齿轮是怎么传动的")
    assert "actions:" not in prompt("为什么在砂—黏土界面，土舱压力不能代表开挖面稳定？")
    assert "初始数列可编辑" in prompt("冒泡排序")
    assert "build({values})" in prompt("冒泡排序") and "Studio.quickSort" not in prompt("冒泡排序")
    assert "Studio.quickSort" in prompt("快排") and "首尾基准" in prompt("快速排序")
    assert "Studio.quickSort" not in prompt("梯度下降")
    assert "三维世界坐标" in prompt("盾构机怎么推进？")
    assert "MN.focus(ctx,x,y)" in prompt("梯度下降") and "intro:" in prompt("梯度下降")
    for topic in ["快速排序", "盾构机怎么推进？", "为什么在砂—黏土界面，土舱压力不能代表开挖面稳定？"]:
        assert "零基础" in prompt(topic)


class Studio:
    page = HTML

    def __init__(self):
        self.calls = []

    async def chat_stream(self, messages, json_output=False):
        assert not json_output and "Studio.plot" in messages[0]["content"] and "quiz:" in messages[0]["content"]
        data = json.loads(messages[-1]["content"])
        assert data["summary"] and "target" in data
        self.calls.append(data)
        await asyncio.sleep(.04)
        yield self.page
        usage({"total_tokens": 511})


def setup(plans):
    profile = ModelProfiles.single(ModelSettings("openai", "fixture", "http://127.0.0.1:1"))
    return patch.dict(app.dependency_overrides, {get_llm_client: lambda: plans, get_model_profiles: lambda: profile})


async def test_single_studio_and_notes(client):
    node, body = await start(client)
    del body["mode"]
    url = f"/api/v1/nodes/{node}/illustrations"
    plans = Studio()
    with setup(plans):
        for suffix in ("", "/mgl", "/themed", "/html"):
            assert (await client.post(url+suffix, json=body)).status_code == 404
        response = await client.post(url+"/studio", json=body)
        assert response.status_code == 200, response.text
        run = response.json()
        assert run["variant"] == "studio" and run["html"] == HTML and run["tokens"] == 511
        assert (await client.post(url+"/studio", json=body)).json() == run
        assert (await client.post(url+"/studio", json={**body,"requestId":key()})).status_code == 409
        assert len(plans.calls) == 1
        runs = f"/api/v1/nodes/{node}/illustration-runs"
        region = {"regionId":body["regionId"]}
        assert (await client.get(runs, params=region)).json() == [{k:v for k,v in run.items() if k!="html"}]
        notes = runs+"/"+run["id"]+"/notes"
        data = dict(requestId=key(),kind="checkpoint",look="右端基准",why="分为两组",position=2.5,fields=["3,1,2","last"])
        for _ in range(2):
            result = await client.post(notes, params=region, json=data)
            assert result.status_code == 200 and result.json()==data, result.text
        assert (await client.post(notes, params=region, json={**data,"position":1})).status_code==409
        assert (await client.post(notes, params=region, json={**data,"fields":["a"*257]})).status_code==422
        assert (await client.get(notes, params={"regionId":"other"})).status_code==404
        review = dict(data, requestId=key(), kind="review", practiceId="missing",questionId="other")
        assert (await client.post(notes, params=region, json=review)).status_code==409
        assert (await client.get(notes, params=region)).json()==[data]
        assert len(plans.calls) == 1


async def test_invalid_and_inflight_duplicate(client):
    node, body = await start(client)
    del body["mode"]
    url = f"/api/v1/nodes/{node}/illustrations/studio"
    plans = Studio()
    with setup(plans):
        plans.page = "<html>incomplete"
        async def post(**change):
            return await client.post(url, json={**body, "requestId": key(), **change})
        assert (await post(revision="0"*16)).status_code == 409
        assert (await post()).status_code == 502
        plans.page = HTML
        results = await asyncio.gather(post(), post())
        assert sorted(r.status_code for r in results) == [200, 409]
        assert len(plans.calls) == 2


async def test_prediction_record_is_personal_and_retry_does_not_duplicate_it(client):
    node, body = await start(client)
    del body["mode"]
    root = f"/api/v1/nodes/{node}"
    scope = {"regionId": body["regionId"]}
    plans = Studio()
    with setup(plans):
        result = await client.post(root + "/illustrations/studio", json=body)
        assert result.status_code == 200
        notes = f"{root}/illustration-runs/{result.json()['id']}/notes"
        point = dict(requestId=key(), kind="checkpoint", look="基准", why="比较", position=1, fields=["3,1,2"])
        assert (await client.post(notes, json=point, params=scope)).status_code == 200
        prediction = dict(point, requestId=key(), kind="prediction", question="哪项先归位？",
                          chosen="3", expected="2", reason="当前基准为末项。")
        for _ in range(2):
            reply = await client.post(notes, params=scope, json=prediction)
            assert reply.status_code == 200 and reply.json() == prediction
        assert (await client.get(notes, params=scope)).json() == [prediction, point]
        units = (await client.get(root + "/knowledge/units", params=scope)).json()["units"]
        assert len(units) == 1 and units[0]["origin"] == "个人预测"
        assert units[0]["claim"] == prediction["question"] and prediction["reason"] in units[0]["examples"][0]
        assert units[0]["sources"][0]["messageId"] == body["messageId"]
        assert not units[0]["links"] and len(plans.calls) == 1
