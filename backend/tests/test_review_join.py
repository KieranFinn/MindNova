"""真实路由和隔离数据库，模拟调用端不出网。"""
import asyncio
from dataclasses import replace
import json
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.deps import get_settings_store
from app.deps_study import get_embedded_intent
from app.main import app
from domain.local_intent import Choice
from domain.model_profiles import ModelProfile
from domain.model_settings import ModelSettings
from services.drift_prompt import DriftPrompt
from services.embedded_intent import EmbeddedIntent
from services.review_join import note_from
from services.basis_prompt import ReviewPrompt
from tests.http_helpers import new_region
from tests.test_inference_timing import runs
from tests.test_intent import Model
from tests.test_node_basis import ROOT, Local, LOCAL, REV, read, send, settled, turn

Q = "为什么会看到影子？"
A = "不透明物体挡住了光。"
NEXT = "光源移动会改变影长吗？"
NOTE = {"topic": NEXT, "summary":{"known": A, "open":NEXT}, "match":0, "drift":"主线"}
SUGGEST = {"completion": NEXT, "first":"光线经过小孔会怎样？",
           "branches":[{"title":"位置","question":"物体的位置有什么影响？"}]}


class Shared(Local):
    def __init__(self):
        super().__init__()
        self.foreground = []

    async def predict(self, prompt, *args):
        self.foreground.append(prompt.request())
        return {**SUGGEST, "note":NOTE}, False


async def source(client, review, question=Q, answer=A, title="投影"):
    region = await new_region(client, title)
    node = region["rootNodeId"]
    msg = await send(client, node, question, answer, review=review)
    return node, dict(regionId=region["id"],messageId=msg["id"],revision=msg["revision"],mode="chat",
                      requestId=str(uuid4()),automatic=True,modelVersion=0,window=4096,withFirst=True,withDirections=True)


async def test_joint_local_full_request_retains_all_fields_and_no_suggestion_in_history(client):
    local = Shared()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    node, body = await source(client,{**LOCAL, "joinPrediction":True})
    payload = {**body,"localRevision":REV, "memoryGb":3, "idleSeconds":60}
    for _ in range(2):
        res = await client.post(ROOT+node+"/intent",json=payload,headers={"Accept":"text/event-stream"})
        assert res.status_code == 200 and NEXT in res.text and "note" not in res.text, res.text
    await settled()
    assert not local.calls and len(local.foreground) == 1 and not app.state.node_reviews.joins
    [request] = local.foreground
    assert request["review"]["topics"] == 0
    assert request["user"].count(Q) == request["user"].count(A) == 1
    basis, _ = await read(node)
    assert basis.topics[0].text == Q and basis.overview.known == A and NEXT not in str(basis)
    [run] = await runs(client,node)
    assert run["label"] == "对话补全 · 分支首问 · 虚节点预测 · 节点整理"


@pytest.mark.parametrize("state", ["继续","结束","待补充"])
async def test_first_turn_reuses_learning_decision_without_empty_history(client, state):
    class Engine:
        async def predict(self, variant, make, guard, **options):
            request = make(1)
            assert request["review"]["decided"] and request["review"]["topics"] == 0
            assert "已有问题" not in request["user"]
            assert "填 null" in request["system"]
            return {"state":state, "completion":NEXT, "first":None, "branches":None,
                    "note":{"summary":{"known":A}}}, request

    store = SimpleNamespace(read=lambda:Choice("Q4_K_M",REV),state=lambda _:SimpleNamespace(installed=True))
    local = EmbeddedIntent(store,Engine())
    app.dependency_overrides[get_embedded_intent] = lambda: local
    node, body = await source(client,{**LOCAL,"joinPrediction":True},title=Q.rstrip("？"))
    payload = {**body,"memoryGb":3,"idleSeconds":60,"localRevision":REV}
    res = await client.post(ROOT+node+"/intent",json=payload)
    assert res.status_code == 200, res.text
    assert res.json()["branches"] == [] and (NEXT in res.text) == (state == "继续")
    await settled()
    basis, _ = await read(node)
    assert bool(basis.topics) == bool(basis.overview.known) == (state == "继续")
    assert not ReviewPrompt(turn(1,basis),4096).options(joint=True)["decided"]
    assert len(await runs(client,node)) == 1


@pytest.mark.parametrize("mode", ["manual","long","none","resources","selection"])
async def test_manual_or_unavailable_join_keeps_durable_local_review(client,mode):
    local = Shared()
    app.dependency_overrides[get_embedded_intent] = lambda:local
    node, body = await source(client,{**LOCAL, "joinPrediction":True},answer=A * (540 if mode == "long" else 1))
    if mode != "none":
        data = {**body,"localRevision":REV,"automatic":mode != "manual",
                "memoryGb":4 if mode == "resources" else 3,"idleSeconds":60}
        if mode == "selection":
            data.update(mode="branch",selection="物体",withFirst=False)
        result = await client.post(ROOT+node+"/intent",json=data)
        assert result.status_code == 200 and "review" not in local.foreground[0]
    await settled()
    assert len(local.calls) == 1 and (await read(node))[0].initial == Q


@pytest.mark.parametrize("scope", ["same","other","missing","bad"])
async def test_api_same_authorized_profile_only_no_paid_repair_or_extra_call(client,monkeypatch,scope):
    base = app.dependency_overrides[get_settings_store]().load_profiles()
    light = ModelProfile("lite","轻量",ModelSettings("openai","lite","http://localhost:1"))
    separate = replace(light,id="other",name="分开",settings=replace(light.settings,model="other"))
    profiles = replace(base,profiles=(*base.profiles,light,separate),
                       tasks={"nodeContext":"other" if scope=="other" else "lite","intent":"lite"})
    app.dependency_overrides[get_settings_store] = lambda: SimpleNamespace(load_profiles=lambda:profiles)
    model = Model("坏格式" if scope=="bad" else {**SUGGEST, **({"note":NOTE} if scope=="same" else {})})
    other = Model(NOTE)
    monkeypatch.setattr("app.deps.client_for",lambda s:other if s.model=="other" else model)
    node,body = await source(client,{"source":"api","window":4096,"joinPrediction":True})
    if scope == "same":
        body.update(withFirst=False, withDirections=False)
    result = await client.post(ROOT+node+"/intent",json=body)
    assert (result.status_code!=200 if scope=="bad" else result.status_code==200),result.text
    await settled()
    assert len(model.calls)==1
    assert ("note" in model.calls[0][0]) == (scope!="other")
    if scope == "same":
        assert model.calls[0][0].startswith("INTENT_COMBINED_JSON\n")
    assert len(other.calls) == int(scope=="other")
    assert bool((await read(node))[0]) == (scope in ("same","other"))
    assert len(await runs(client,node)) == len(model.calls)+len(other.calls)


def test_nested_prediction_cannot_become_unresolved_or_overwrite_the_track():
    item = turn(0,q=Q,a=A)
    reply = note_from(ReviewPrompt(item,4096),{**SUGGEST, "note":NOTE})
    assert NEXT not in json.dumps(reply,ensure_ascii=False)
    assert item.advance(reply).topics[0].text == Q


async def test_remote_suggestions_do_not_take_over_local_review_or_wait_for_them(client, monkeypatch):
    local = Shared()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    base = app.dependency_overrides[get_settings_store]().load_profiles()
    light = ModelProfile("lite", "预测", ModelSettings("openai", "lite", "http://localhost:1"))
    profiles = replace(base, profiles=(*base.profiles, light), tasks={"intent": "lite"}, intent_source="api")
    app.dependency_overrides[get_settings_store] = lambda: SimpleNamespace(load_profiles=lambda: profiles)
    model = Model(SUGGEST)
    monkeypatch.setattr("app.deps.client_for", lambda _: model)
    node, body = await source(client, {**LOCAL, "joinPrediction": True})
    assert not app.state.node_reviews.joins
    await settled()
    assert len(local.calls) == 1 and not local.foreground and not model.calls
    response = await client.post(ROOT + node + "/intent", json=body)
    assert response.status_code == 200 and NEXT in response.text, response.text
    assert len(model.calls) == 1 and "note" not in model.calls[0][0]
    assert (await read(node))[0].initial == Q and len(await runs(client, node)) == 2


async def test_actual_tokenizer_rejects_joint_before_decoding_and_keeps_original(client):
    class Tokenizer:
        def __init__(self):
            self.calls = []

        async def predict(self, variant, make, guard, **options):
            guard()
            req = make(1)
            if req["mode"] == "context":
                self.calls.append("review")
                return NOTE, req
            assert "review" in req
            raw = make(.4)
            assert "review" not in raw and json.loads(raw["user"])["我读到的答案"] == A*20
            self.calls.append("prediction")
            return SUGGEST, raw

    store = SimpleNamespace(read=lambda:Choice("Q4_K_M",REV),state=lambda _:SimpleNamespace(installed=True))
    local = EmbeddedIntent(store,Tokenizer())
    app.dependency_overrides[get_embedded_intent] = lambda:local
    node, body = await source(client,{**LOCAL, "joinPrediction":True},answer=A*20)
    res = await client.post(ROOT+node+"/intent",json={**body,"localRevision":REV,"memoryGb":3,"idleSeconds":60})
    assert res.status_code == 200, res.text
    await settled()
    assert local.runtime.calls == ["prediction", "review"]
    assert [r["label"] for r in await runs(client,node)] == ["对话补全 · 分支首问 · 虚节点预测","节点整理"]


async def test_interrupted_local_prediction_finishes_only_the_pending_note(client):
    started = asyncio.Event()

    class Interrupt(Shared):
        async def predict(self, prompt, *args):
            assert prompt.review
            started.set()
            await asyncio.Event().wait()

    local = Interrupt()
    app.dependency_overrides[get_embedded_intent] = lambda:local
    node, body = await source(client,{**LOCAL, "joinPrediction":True})
    data = {**body,"localRevision":REV,"memoryGb":3,"idleSeconds":60}
    request = asyncio.create_task(client.post(ROOT+node+"/intent", json=data))
    try:
        await asyncio.wait_for(started.wait(), 2)
    finally:
        request.cancel()
        await asyncio.gather(request,return_exceptions=True)
    await settled()
    assert len(local.calls) == 1 and (await read(node))[0].initial == Q
    assert [item["status"] for item in await runs(client,node)] == ["cancelled","completed"]


def test_late_answer_reuses_classification_and_fresh_topic_does_not_open_a_second_drift():
    first = turn(0,q=Q,a=A).advance(NOTE | {"topic":Q})
    second = turn(1,first,q="换一个例子可以吗？",a="挡住光的物体也可以是一只手。")
    drift = DriftPrompt(first.drift,second.target.question.content,4096)
    assert drift.validate({"关系":"相关"}, "a1")[0] == 0
    assert drift.validate({"关系":"无关","direction":"其他","cue":"没有依据"}, "a1") is None
    assert not drift.request()["watching"]
    assert drift.validate({"关系":"延续新题","cue":"例子"}, "a1") is None
    request = ReviewPrompt(second,4096,decided=True)
    assert request.options(joint=True)["decided"]
    note = note_from(request,{"note":{"match":1,"summary":{},"relation":"举例"}})
    assert second.advance(note).topics[0].merges == 1


def test_long_opening_background_and_suggested_values_never_replace_the_research_question():
    q = "我刚开始自学，想知道物体离光源越近影子为何越大。" + "可以用简单的例子讲清楚吗？"*18
    target = turn(0,q=q,a="把物体放在距离光源10厘米处。")
    data = {"completion":"换成15厘米呢？", "note":{"drift":"主线","question":"改为10厘米。","topic":"10厘米时影子如何？",
            "summary":{"goal":"测量10厘米的影子", "open":"换成15厘米呢？"}}}
    state = target.advance(note_from(ReviewPrompt(target,4096),data))
    assert state.question == state.initial and len(state.initial) <= 200 and "10" not in state.initial
    assert len(state.topics) == 1 and "影子" in state.topics[0].text and "10" not in state.topics[0].text
    assert state.overview.goal == "物体离光源越近影子为何越大" and not state.overview.open
