"""临时库走提交事件、共享快照和配置校验。不需要模型文件或外部连接。"""
import asyncio
import json
from dataclasses import asdict, replace
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.deps import get_llm_client, get_settings_store
from app.deps_study import get_embedded_intent
from app.main import app
from app.node_reviews import _apply, _read
from domain.context_policy import STRATEGY, Turn
from domain.datetime_utils import utc_now
from domain.local_intent import ReviewInterrupted
from domain.message import ContextTrace, Message
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from domain.node import Node
from domain.node_basis import Basis, Snapshot, recipient
from infra.db import get_db
from infra.llm_client import FakeLLMClient
from infra.metal_intent import MetalIntent
from infra.repositories import MessageRepository, NodeRepository
from infra.repositories.node_basis import BasisRepository
from services.answer_context import Source
from services.basis_prompt import ReviewPrompt
from services.errors import ConflictError
from services.intent_service import IntentService
from services.node_context import developer_view
from tests.http_helpers import new_region
from tests.test_intent import Model, ROOT


REV = "a" * 32
LOCAL = {"source":"local", "localRevision":REV, "window":4096, "memoryGb":3, "idleSeconds":60}
RECEIVER = recipient(REV, "", 0)


def plan(topic="为什么有阴影？", match=0, **fields):
    return {"topic": topic, "match": match, "summary": "观察光源与阴影", **fields}


def turn(n, prior=None, q="问题", a="回答"):
    node = Node.create_root("n", "r", "主题")
    now = utc_now()
    pair = Turn(0, Message(f"q{n}", "n", "user", q, now, n*2+1),
                Message(f"a{n}", "n", "assistant", a, now, n*2+2), n)
    return Snapshot(node, pair, RECEIVER, (), prior)


def test_tracks_move_and_short_inputs_remain_exact():
    state = turn(0, q="  原句？", a="观察光源与阴影。边界 3 秒").advance(plan(question="改写", answer="新答案"))
    assert state.initial == state.question == "  原句？" and state.answer == "观察光源与阴影。边界 3 秒"
    assert state.topics[0].merges == 0
    for i in range(1, 5):
        state = turn(i, state, q=f"问题{i}").advance(plan(f"问题{i}", summary=None))
    state = turn(5, state).advance(plan("能举例说明阴影怎样形成？", 1, summary=None))
    state = turn(6, state).advance(plan("阴影取决于什么？", 5, summary=None))
    assert state.summary == "观察光源与阴影。" and state.topics[-1].merges == 2
    state = turn(7, state).advance(plan("独立问题"))
    assert [t.id for t in state.topics] == ["q2","q3","q4","q0","q7"]
    assert Basis.decode(asdict(state)) == state
    with pytest.raises(ValueError):
        turn(7, state).advance(plan())
    for reply in (plan(match=True),plan(match=6),plan("x"*51)):
        fresh = turn(8, state, q="下一轮").advance(reply)
        assert fresh.topics == state.topics and fresh.initial == state.initial and fresh.question == "下一轮"


def test_long_text_requires_bounded_model_result_and_protects_formula():
    snap = turn(1, q="短"*200, a="V=V0+qt。" * 55)
    assert snap.advance(plan(answer="V=V0+qt")).question == snap.target.question.content
    snap = turn(1, q="问题很长"*80, a="V=V0+qt。" * 55)
    for fields in ({"question": "n"*201}, {"answer": "n"*201}, {"answer": "V=qt-V0"}, {"answer":"增加十倍 50"}):
        note = snap.advance(plan(**{"question":"问题","answer":"V=V0+qt", **fields}))
        assert "V=V0+qt" in note.answer and len(note.question) <= 200 and note.initial == note.question
        assert "n" not in note.question and "n" not in note.answer and "50" not in note.answer
    item = snap.advance(plan(answer="V=V0+qt",question="问题",summary="总计150字以内"))
    assert "问题" in item.question and not item.summary


class Local:
    def __init__(self):
        self.calls = []
        self.wait = asyncio.Event()
        self.started = asyncio.Event()
        self.wait.set()
        self.interrupt = False

    def check(self, rev):
        assert rev == REV
        return "Q4_K_M"

    async def understand(self, request, rev, memory, idle):
        assert self.check(rev) and memory == 3 and idle == 60
        data = json.loads(request(1)["user"])
        self.calls.append(data)
        self.started.set()
        await self.wait.wait()
        if self.interrupt:
            self.interrupt = False
            raise ReviewInterrupted
        return plan(data["本次提问"], summary="光的直线传播", background="物体遮挡光线")


async def send(client, node, q, a, *, review=LOCAL, key=None, **extra):
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(a, chunk_delay=0)
    payload = {"requestId": key or str(uuid4()), "content":q, "modelVersion":0, "nodeReview":review, **extra}
    response = await client.post(ROOT+node+"/messages?stream=v2", json=payload)
    assert "event: done" in response.text, response.text
    return (await client.get(ROOT+node+"/messages")).json()[-1]


async def settled():
    pending = app.state.node_reviews.tasks
    if pending:
        await asyncio.wait_for(asyncio.gather(*list(pending.values())), 4)
    assert not pending


async def read(node):
    async for db in app.dependency_overrides[get_db]():
        return await BasisRepository(db).read(node)


async def test_background_is_durable_reorders_and_does_not_block(client):
    local = Local()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    root = (await new_region(client))["rootNodeId"]
    local.wait.clear()
    local.interrupt = True
    key = str(uuid4())
    first = await send(client, root, "原始问题", "第一轮条件", key=key)
    try:
        await asyncio.wait_for(local.started.wait(), 2)
        assert not (await read(root))[0]
        await send(client, root, "原始问题", "重复请求", key=key)
        last = await send(client, root, "新的角度", "后来的条件")
    finally:
        local.wait.set()
        await settled()
    assert [q["本次提问"] for q in local.calls] == ["原始问题", "原始问题", "新的角度"]
    data = (await read(root))[0]
    assert data and data.initial == "原始问题" and data.answer == "后来的条件" and len(data.topics) == 2
    assert local.calls[-1]["已有问题"] == {"1":"原始问题"}
    async for db in app.dependency_overrides[get_db]():
        old = await _read(db, root, first["id"], RECEIVER)
        assert old.current and old.prior.answer == "第一轮条件" and not old.history
        assert not await _apply(db, old, plan("迟到的修改"))
        await db.rollback()
        assert not (await _read(db, root, last["id"], recipient(None,"other",0))).prior
        assert (await _read(db, root, last["id"], RECEIVER)).current
    assert (await read(root))[0] == data


async def test_exclusions_and_manual_branch_are_frozen(client):
    local = Local()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    root = (await new_region(client))["rootNodeId"]
    first = await send(client, root, "不应进入之后整理", "旧的前提")
    anchor = await send(client, root, "新的主题", "先观察阴影。再移动手电筒。", omitSources=[first["id"]])
    await settled()
    assert "旧的前提" not in str(local.calls[-1]) and "不应进入" not in str(local.calls[-1])
    result = await client.post(ROOT+root+"/children", json={"title":"移动", "forkMessageId":anchor["id"],"selection":"再移动手电筒。"})
    assert result.status_code in (200,201), result.text
    child = result.json()["id"]
    await send(client, root, "后来的问题", "不可穿越到分叉处", review=None)
    await send(client, child, "实际改写的首问", "独立子节点的回答")
    await settled()
    state, origin = await read(child)
    assert origin.excerpt == "再移动手电筒。"
    assert state.initial == "实际改写的首问" and len(state.topics) == 1 and state.background == "物体遮挡光线"
    assert local.calls[-1]["分叉原文"] == origin.excerpt and "不可穿越" not in str(local.calls[-1])
    await send(client, root, "改变父话题", "之后的回答")
    await settled()
    assert (await read(child)) == (state, origin)


async def test_paid_review_needs_profile_and_no_repeat(client, monkeypatch):
    root = (await new_region(client))["rootNodeId"]
    await send(client, root, "未授权", "普通问答", review={"source":"api"})
    await settled()
    assert not (await read(root))[0]
    profiles = replace(app.dependency_overrides[get_settings_store]().load_profiles(), tasks={})
    review = ModelProfiles.single(ModelSettings("openai", "tiny", "http://127.0.0.1:1")).chat
    profiles = replace(profiles, profiles=(*profiles.profiles, replace(review,id="task",name="整理")),
                       tasks={"nodeContext":"task"})
    app.dependency_overrides[get_settings_store] = lambda: SimpleNamespace(load_profiles=lambda:profiles)
    model = Model(plan("整理步骤"))
    monkeypatch.setattr("app.deps.client_for",lambda _:model)
    key = str(uuid4())
    for _ in range(2):
        await send(client, root, "整理步骤", "已完成", review={"source":"api"},key=key)
        await settled()
    assert len(model.calls) == 1 and (await read(root))[0].answer == "已完成"


async def test_foreground_takes_slot_and_reuses_process(tmp_path, monkeypatch):
    runner = MetalIntent(tmp_path, None)
    running = asyncio.Event()

    async def load(*_):
        pass

    async def generate(request, *_):
        if request == "background":
            running.set()
            await asyncio.Event().wait()
        return {"result":request}, {}

    monkeypatch.setattr(runner, "_load",load)
    monkeypatch.setattr(runner, "_send",generate)
    background = asyncio.create_task(runner.predict("Q4_K_M", "background", lambda:None, priority=4))
    await asyncio.wait_for(running.wait(), 1)
    assert (await runner.predict("Q4_K_M", "manual", lambda:None, priority=0))[0]["result"] == "manual"
    with pytest.raises(ReviewInterrupted):
        await background
    assert not runner.active and not runner.queue
    await runner.unload()


async def test_submitted_focus_and_tight_local_window(client):
    local = Local()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    region = await new_region(client)
    root = region["rootNodeId"]
    first = await send(client, root, "为何形成影子", "光线被阻挡")
    await settled()
    original = (await read(root))[0]
    async for db in app.dependency_overrides[get_db]():
        nodes = NodeRepository(db)
        messages = MessageRepository(db)
        repo = BasisRepository(db)
        key = str(uuid4())
        now = utc_now()
        await messages.save(Message("q", root, "user", "能换个例子吗", now, request_id=key))
        pending = await messages.save(Message("a", root, "assistant", "", now, status="generating", request_id=key))
        view = await developer_view(nodes, messages, repo, root)
        assert view["pending"] == "能换个例子吗" and view["basis"]["message"] == first["id"]
        trace = ContextTrace(audit={"strategy":STRATEGY,"task":"continue","items":[]})
        answer = replace(pending, content="灯照纸板", status="completed", context=trace)
        await messages.update(answer)
        candidate = await _read(db, root, "a", RECEIVER)
        assert candidate.prior == original and not candidate.history
        for changed in (replace(trace, restrictions={"sources":[first["id"]]}),
                        replace(trace, audit={**trace.audit, "task":"new"})):
            await messages.update(replace(answer, context=changed))
            assert not (await _read(db, root, "a", RECEIVER)).prior
        assert not await _apply(db, candidate, plan("过期结果"))
        assert (await repo.read(root))[0] == original
        await db.rollback()


async def test_new_idea_uses_approved_progress_without_copying_dialogue(client):
    local = Local()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    region = await new_region(client)
    root = region["rootNodeId"]
    first = await send(client, root, "怎样解释光影？", "这条回答只在原节点。光的直线传播")
    await settled()
    async for db in app.dependency_overrides[get_db]():
        nodes, messages = NodeRepository(db), MessageRepository(db)
        async def idle(_):
            return None
        service = IntentService(nodes, messages, SimpleNamespace(get=idle), None, BasisRepository(db))
        src = Source(root, region["id"], first["id"], first["revision"])
        data = await service.idea_fields("new", "opening", src, RECEIVER)
        assert data == {"进展":"光的直线传播","思考轨迹":[{"问题":"怎样解释光影？","合并次数":0}]}
        assert not await service.idea_fields("new", "opening", src, recipient(None,"other",0))
        one = await service.idea_fields(root, "name", src, RECEIVER)
        assert "这条回答只在原节点。光的直线传播" in one.values()
        await messages.save(Message("q", root, "user", "更新的问题", utc_now()))
        await messages.save(Message("a", root, "assistant", "更新的回答", utc_now()))
        with pytest.raises(ConflictError):
            await service.idea_fields(root, "name", src, RECEIVER)
        await db.rollback()


def test_new_question_overrides_fork_assumptions():
    from domain.node_basis import Origin
    origin = Origin("parent", "source", "v", "另一条件", "原先固定间距")
    snap = replace(turn(1, q="改为移动", a="只移动屏幕"), origin=origin, quote=origin.excerpt)
    assert "原先固定间距" not in ReviewPrompt(snap, 4096).request()["user"]
    basis = snap.advance(plan("怎么移动", summary="原先固定间距"))
    assert basis.background == origin.background
    assert basis.initial == "改为移动" and basis.overview.known == "只移动屏幕"
    assert "原先固定间距" not in basis.summary and "只移动屏幕" in basis.summary
    recovered = snap.advance(plan("移动5厘米？"))
    assert not recovered.topics and recovered.answer == "只移动屏幕"
