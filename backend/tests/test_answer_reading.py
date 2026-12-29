"""隔离库走真实聊天与预测入口。预读只做本机前缀计算。"""
import asyncio
from dataclasses import replace
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.deps import get_llm_client
from app.deps_study import get_embedded_intent
from app.main import app
from domain.context_policy import STRATEGY
from domain.local_intent import Choice, LocalFailure
from domain.message import ContextTrace
from domain.ports import LLMError
from infra.metal_intent import MetalIntent
from services.embedded_intent import EmbeddedIntent
from services.node_context import reading_snapshot
from tests.http_helpers import new_region
from tests.test_inference_timing import runs
from tests.test_node_basis import LOCAL, RECEIVER, REV, ROOT, read, settled, turn
from tests.test_review_join import A, NEXT, Q

AUTO = {**LOCAL, "joinPrediction":True, "readAhead":dict(chat=True, first=False, directions=False, capsule=True)}
PART = A + '把灯移近纸板，记下纸板上写的“正面”和 "反面" 分别朝向哪里。\n' * 12


class Core:
    generation = 0

    def __init__(self, fail):
        self.fail = fail
        self.ready = asyncio.Event()
        self.parts, self.requests, self.released = [], [], []

    async def prepare(self, variant, make, guard, **policy):
        guard()
        self.parts.append(make(1))
        self.ready.set()
        if self.fail:
            raise LocalFailure("本机预读失败")
        return {"prepared":256, "more":False, "elapsedMs":17}

    async def discard(self, key):
        self.released.append(key)

    async def predict(self, variant, make, guard, **policy):
        guard()
        self.requests.append(make(1))
        return {"state":"继续", "completion":NEXT, "note":{"answer":A,"summary":{"known":A}}}, self.requests[-1]


async def stream(client, *, stop=False, fail=False, budget=AUTO, body=PART, wait=True):
    engine = Core(fail)
    store = SimpleNamespace(read=lambda:Choice("Q4_K_M", REV), state=lambda _:SimpleNamespace(installed=True))
    local = EmbeddedIntent(store, engine)
    app.dependency_overrides[get_embedded_intent] = lambda:local

    class Chat:
        async def chat_stream(self, messages, **kwargs):
            yield body
            if wait:
                await asyncio.wait_for(engine.ready.wait(), 2)
            assert not engine.requests
            if stop:
                raise LLMError("llm_interrupted", "中断回答")
            yield "大光源下的情况仍需验证。"

    app.dependency_overrides[get_llm_client] = Chat
    region = await new_region(client, "投影")
    node = region["rootNodeId"]
    response = await client.post(ROOT+node+"/messages?stream=v2", json={
        "content":Q, "modelVersion":0, "requestId":str(uuid4()), "nodeReview":budget})
    assert ("event: done" in response.text) != stop, response.text
    if not stop:
        answer = (await client.get(ROOT+node+"/messages")).json()[-1]
        payload = dict(regionId=region["id"], messageId=answer["id"], revision=answer["revision"],
                       mode="chat", automatic=True, modelVersion=0, requestId=str(uuid4()), localRevision=REV,
                       window=4096, memoryGb=3, idleSeconds=60, capsule=True)
        response = await client.post(ROOT+node+"/intent", json=payload)
        assert response.status_code == 200 and NEXT in response.text, response.text
    await settled()
    await asyncio.wait_for(asyncio.gather(*app.state.node_reviews.readers), 2)
    return node, engine


async def test_same_stream_exact_prefix_even_when_open_question_arrives_last(client):
    node, engine = await stream(client)
    [part], [final] = engine.parts, engine.requests
    assert part["prepare"] and not final.get("prepare")
    assert part["system"] == final["system"] and final["user"].startswith(part["user"])
    assert not part["review"]["openNeeded"] and final["review"]["openNeeded"]
    assert engine.released == [part["readAhead"]] == [final["readAhead"]]
    note = (await read(node))[0]
    assert note.answer.startswith(A) and note.answer.endswith("仍需验证。")
    reading, joint = await runs(client, node)
    assert reading["label"] == "回答预读" and reading["inferenceMs"] == 17
    assert joint["label"] == "对话补全 · 节点整理"


async def test_stop_releases_prefix_without_predicting_or_committing_notes(client):
    node, engine = await stream(client, stop=True)
    assert engine.released == [engine.parts[0]["readAhead"]] and not engine.requests
    assert not (await read(node))[0]


async def test_failed_prefill_does_not_interrupt_chat_or_duplicate_request(client):
    node, engine = await stream(client, fail=True)
    assert len(engine.parts) == len(engine.requests) == len(engine.released) == 1
    assert (await read(node))[0].overview.known == A


@pytest.mark.parametrize("fields", [
    dict(reference_ids=("r",)), dict(study_seqs=(3,)), dict(figure_id="f"),
    dict(audit={"strategy":STRATEGY, "omittedItems":[1]}),
])
async def test_sensitive_material_is_rejected_before_fetching_history(fields):
    snap = turn(0)
    trace = ContextTrace(**({"audit":{"strategy":STRATEGY}} | fields))
    answer = replace(snap.target.answer, context=trace, status="generating", request_id=str(uuid4()))
    assert await reading_snapshot(None, None, None, snap.node, snap.target.question, answer, RECEIVER) is None


@pytest.mark.parametrize("body,budget", [(A, AUTO), (PART, {**LOCAL, "joinPrediction":True})])
async def test_short_answer_and_old_client_do_not_wake_reader(client, body, budget):
    _, engine = await stream(client, body=body, budget=budget, wait=False)
    assert not engine.parts and len(engine.requests) == 1


async def test_manual_request_has_priority_even_during_cold_start():
    engine = MetalIntent(None, None)
    loading, resume = asyncio.Event(), asyncio.Event()

    async def load(*_):
        loading.set()
        await resume.wait()
        engine.can_prepare = True

    engine._load = load
    key = "b"*32
    pending = asyncio.create_task(engine.prepare("Q4_K_M", lambda _:dict(prepare=True,readAhead=key),
                                                  lambda:None, key=key, started=False))
    await loading.wait()
    entered = []

    async def manual():
        async with engine._turn(0):
            entered.append(True)

    active = asyncio.create_task(manual())
    await asyncio.sleep(0)
    resume.set()
    assert await pending == {}
    await active
    assert entered and not engine.reader
    assert not await engine.prepare("Q4_K_M", lambda _:None, lambda:None, key=key, started=True)
