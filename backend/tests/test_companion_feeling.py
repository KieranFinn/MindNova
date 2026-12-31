"""桌宠感知心情：只借本机模型，不写记录，失败时安静地返回空。"""
import json

import pytest

from app.deps_study import get_embedded_intent
from app.main import app
from domain.local_intent import LocalFailure, ReviewInterrupted
from infra.metal_intent import MetalIntent
from services.embedded_intent import EmbeddedIntent
from services.feeling_prompt import FEELINGS, FeelingPrompt
from tests.test_embedded_intent import activate, store  # noqa: F401

PATH = "/api/v1/companion/feeling"
REV = "a" * 32


async def test_reads_one_sentence_with_the_selected_local_model(client, store):  # noqa: F811
    local = await activate(store)
    seen = []

    async def predict(variant, make, guard, **policy):
        guard()
        data = make(1)
        seen.append((variant, data, policy))
        return {"心情": "难过", "强度": 2}, data

    local.runtime.predict = predict
    app.dependency_overrides[get_embedded_intent] = lambda: local
    body = {"text": "  唉，又错了 ", "localRevision": local.status().revision, "memoryGb": 3, "idleSeconds": 60}
    response = await client.post(PATH, json=body)
    assert response.json() == {"feeling": "sad", "level": 2}
    variant, data, policy = seen[0]
    assert data["mode"] == "feeling" and data["user"] == "这句话：唉，又错了" and "唉，又错了" not in json.dumps(policy)
    # 与后台笔记同级，提问、补全和话题判断都排在它前面。
    assert policy["priority"] == 4 and policy["memory_gb"] == 3 and policy["idle_seconds"] == 60
    # 换过模型后旧请求不再借用。
    assert (await client.post(PATH, json={**body, "localRevision": REV})).json() == {} and len(seen) == 1
    for failure in (LocalFailure("内存不足"), ReviewInterrupted()):
        async def fail(*args, error=failure, **policy):
            raise error
        local.runtime.predict = fail
        response = await client.post(PATH, json=body)
        assert response.status_code == 200 and response.json() == {}


async def test_no_local_model_means_no_request(client):
    app.dependency_overrides[get_embedded_intent] = lambda: None
    assert (await client.post(PATH, json={"text": "谢谢", "localRevision": REV})).json() == {}
    for bad in ({"text": ""}, {"text": "字" * 2001}, {"localRevision": "x"}, {"memoryGb": 8}):
        assert (await client.post(PATH, json={"text": "谢谢", "localRevision": REV, **bad})).status_code == 422


def test_prompt_is_short_and_answers_are_checked():
    long = FeelingPrompt("很长的材料" * 400).request()
    assert len(long["user"]) < 320 and long["window"] == 4096
    assert {FeelingPrompt.read({"心情": name, "强度": 1})["feeling"] for name in FEELINGS} == set(FEELINGS.values())
    assert FeelingPrompt.read({"心情": "平静"}) == {"feeling": "calm", "level": 1}
    for bad in ({}, {"心情": "无聊", "强度": 1}, {"心情": "难过", "强度": 4}, {"心情": "难过", "强度": "强"}):
        assert FeelingPrompt.read(bad) == {}


@pytest.mark.parametrize("able", [True, False])
async def test_older_core_is_never_sent_an_unknown_task(able):
    runtime = MetalIntent(None, None)
    runtime.can_feel = able
    sent = []

    async def exchange(payload, emit=None):
        sent.append(payload["mode"])
        return {"text": '{"心情":"平静"}', "firstMs": 1, "elapsedMs": 2, "input": 3, "output": 4, "allocated": 4096,
                "memory": {"peakResident": 1, "peakFootprint": 1, "peakMetal": 1}}

    runtime._exchange = exchange
    data, _ = await runtime._send(FeelingPrompt("你好").request, lambda: None, None)
    assert (sent, data) == ((["feeling"], {"心情": "平静"}) if able else ([], {}))
