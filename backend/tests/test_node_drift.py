"""真实的提交后整理、消息迁移、自由区与撤销；只替换模型传输。"""
import json
from dataclasses import asdict

import pytest
from sqlalchemy import select
from app.deps_study import get_embedded_intent
from app.main import app
from domain.node_basis import Basis
from infra.db import DBFigure, DBFigureAnchor, DBNode, DBStep, DBPlacement, get_db
from infra.schema import DBPractice, DBPracticeCase, DBStudy
from infra.repositories.study import StudyRepository
from domain.evidence import content_revision
from tests.test_history import steps_of
from services.drift_prompt import DriftPrompt
from tests.test_node_basis import Local, ROOT, new_region, read, send, settled, turn


def classified(q, label, direction=""):
    return dict(cue=q[:6], drift=label, direction=direction, topic=q[:50], match=0,
                summary={"goal":q[:12], "known":"", "shift":"", "open":""})


def test_no_drift_for_extensions_and_no_baseline_pollution():
    def add(index, note, q, label, direction=""):
        return turn(index, note, q).advance(classified(q, label, direction))
    base = add(0, None, "神经网络如何学习？", "主线")
    deeper = add(1, base, "梯度是什么？", "主线")
    related = add(2, deeper, "和牛顿法有什么不同？", "主线")
    assert not related.drift.first and related.drift.baseline == base.drift.baseline
    first = add(3, related, "骑车怎么换挡？", "偏移", "自行车")
    chat = add(4, first, "哈哈", "闲聊")
    assert chat.drift.first == first.message and chat.drift.rounds == 5
    assert chat.topics == related.topics and chat.overview == related.overview
    assert "自行车" not in chat.drift.baseline and "哈哈" not in chat.drift.baseline
    same = add(5, chat, "后轮齿数呢？", "同向偏移")
    assert same.drift.second == same.message and same.drift.first == first.message
    again = DriftPrompt(same.drift, "自行车传动比呢？", 4096)
    assert again.validate(classified(again.question, "偏移", "传动比"), "a6")[0] == 0
    for i in range(6, 9):
        same = add(i, same, "梯度是什么？", "主线")
        assert same.drift.first == first.message and same.drift.second == "a5"
    assert not add(9, same, "继续讲梯度", "主线").drift.first
    boundary = add(4, first, "后轮齿数呢？", "同向偏移")
    assert boundary.drift.rounds == 5 and boundary.drift.second == boundary.message
    other = add(5, chat, "太空飞船如何转向？", "偏移", "航天")
    assert other.drift.first == other.message and not other.drift.second
    assert not add(1, base, "这个呢？", "同向偏移").drift.first
    raw = asdict(same)
    assert Basis.decode(raw) == same
    raw.pop("drift")
    assert not Basis.decode(raw).drift.first
    assert not turn(1, base, "无依据").advance(classified("错误引用","偏移","错误")).drift.first
    assert not add(1, base, "无依据", "偏移", "<i>不合法</i>").drift.first


class Review(Local):
    async def understand(self, request, rev, memory, idle):
        data = json.loads(request(1)["user"])
        self.calls.append(data)
        q = data["本次提问"]
        if "齿轮" in q:
            return classified(q, "同向偏移")
        if "自行车" in q:
            return classified(q, "偏移", "自行车传动")
        if "哈哈" in q:
            return classified(q, "闲聊")
        return classified(q, "主线")


async def scenario(client, *, smalltalk=True):
    local = Review()
    app.dependency_overrides[get_embedded_intent] = lambda:local
    root = (await new_region(client))["rootNodeId"]
    path = ROOT + root
    turns = []
    questions = ["机器如何学习？", "自行车换挡为什么省力？", "那后轮齿轮有什么影响？"]
    if smalltalk:
        questions.insert(2, "哈哈")
    for q in questions:
        answer = await send(client, root, q, "答复"+q)
        await settled()
        turns.append(answer["id"])
        view = (await client.get(path + "/drift", params={"message":answer["id"]})).json()
        if len(turns) == 2:
            assert view.get("stage") == 1, (view, local.calls, await read(root))
            assert (await client.post(path+"/drift",json={"action":"accept","proof":view["proof"]})).status_code == 409
    assert len(local.calls) == len(questions) and local.calls[-1].get("待观察方向") == "自行车传动", local.calls
    assert view["stage"] == 2 and view["event"] == turns[-1], view
    return path, turns, {"proof":view["proof"],"action":"accept"}


@pytest.mark.parametrize("hide", [False, True])
async def test_undo_keeps_confirmed_pair_until_node_refresh(client, hide):
    path, answers, decision = await scenario(client, smalltalk=False)
    src = path.removeprefix(ROOT)
    local = app.dependency_overrides[get_embedded_intent]()
    original = (await read(src))[0]
    moved = (await client.post(path+"/drift", json=decision)).json()
    assert not (await read(src))[0].drift.first
    assert not (await read(moved["nodeId"]))[0].drift.first
    undo = await client.post(ROOT+moved["nodeId"]+"/drift", json={"action":"undo", "proof":moved["undo"]})
    assert undo.status_code == 200, undo.text
    restored = (await read(src))[0]
    assert restored.drift.rounds == 3 and restored.drift.baseline == original.drift.baseline
    assert restored.references == original.references and restored.overview == original.overview
    view = (await client.get(path+"/drift", params={"message":answers[-1]})).json()
    assert view["stage"] == 2 and [view["first"],view["event"]] == answers[1:]
    assert view["direction"] == "自行车传动" and view["proof"] != decision["proof"]
    assert (await client.post(path+"/drift", json=decision)).status_code == 409
    assert len(local.calls) == 3
    if hide:
        action = {"action":"dismiss","proof":view["proof"]}
        assert (await client.post(path+"/drift", json=action)).status_code == 200
        assert (await client.get(path+"/drift", params={"message":answers[-1]})).json() == {}
    fourth = await send(client, src, "机器如何学习新的知识？", "给出例子")
    await settled()
    held = (await read(src))[0].drift
    assert held.rounds == 4 and held.hidden is hide and [held.first,held.second] == answers[1:]
    next_view = (await client.get(path+"/drift", params={"message":fourth["id"]})).json()
    if hide:
        assert next_view == {}
    else:
        assert next_view["stage"] == 2 and next_view["event"] == answers[-1]
    fifth = await send(client, src, "机器学习时如何验证结果？", "测试结果")
    await settled()
    refreshed = (await read(src))[0].drift
    assert refreshed.rounds == 5 and refreshed.baseline and refreshed == refreshed.clear()
    assert (await client.get(path+"/drift", params={"message":fifth["id"]})).json() == {}


async def test_failed_refresh_preserves_pair_and_undo_can_repeat(client, monkeypatch):
    path, answers, decision = await scenario(client)
    src = path.removeprefix(ROOT)
    for _ in range(2):
        moved = (await client.post(path+"/drift", json=decision)).json()
        payload = {"action":"undo", "proof":moved["undo"]}
        assert (await client.post(ROOT+moved["nodeId"]+"/drift", json=payload)).status_code == 200
        view = (await client.get(path+"/drift", params={"message":answers[-1]})).json()
        assert [view["first"],view["event"]] == [answers[1],answers[3]]
        decision["proof"] = view["proof"]
    local = app.dependency_overrides[get_embedded_intent]()
    assert len(local.calls) == 4
    before = (await read(src))[0]

    async def invalid(*args):
        return {}

    with monkeypatch.context() as patch:
        patch.setattr(local, "understand", invalid)
        await send(client, src, "机器如何学习？", "样本")
        await settled()
    assert (await read(src))[0] == before
    await send(client, src, "机器如何学习新的知识？", "举个例子")
    await settled()
    state = (await read(src))[0].drift
    assert state.rounds == 5 and not state.first


async def test_drift_accept_and_undo_recheck_both_nodes_but_dismiss_still_works(client):
    path, answers, decision = await scenario(client)
    body = {"title": "与偏移无关的分支", "forkMessageId": answers[0]}
    child = (await client.post(path + "/children", json=body)).json()["id"]
    original = (await client.get(path + "/messages")).json()
    denied = await client.post(path + "/drift", json=decision)
    assert denied.status_code == 409 and denied.json()["detail"]["code"] == "node_has_children"
    assert (await client.get(path + "/messages")).json() == original
    assert (await client.delete(ROOT + child)).status_code == 200
    moved = (await client.post(path + "/drift", json=decision)).json()
    target = ROOT + moved["nodeId"]
    payload = {"action": "undo", "proof": moved["undo"]}
    for node in (path, target):
        branch = (await client.post(node + "/children", json={"title": "新分支"})).json()["id"]
        denied = await client.post(target + "/drift", json=payload)
        assert denied.status_code == 409 and denied.json()["detail"]["code"] == "node_has_children"
        assert len((await client.get(target + "/messages")).json()) == 4
        assert (await client.delete(ROOT + branch)).status_code == 200
    assert (await client.post(target + "/drift", json=payload)).status_code == 200
    assert (await client.get(path + "/messages")).json() == original


@pytest.mark.parametrize("action", ["accept", "dismiss", "conflict", "late", "changed", "rollback"])
async def test_move_two_turns(client, action):
    path, answers, decision = await scenario(client)
    src = path.split("/")[-1]
    original = (await client.get(path+"/messages")).json()
    if action == "dismiss":
        assert (await client.post(path + "/children", json={"title": "允许忽略提醒"})).status_code == 200
        result = await client.post(path+"/drift", json={**decision,"action":"dismiss"})
        assert result.status_code == 200, result.text
        held = (await read(src))[0].drift
        assert held.hidden and held.first == answers[1] and held.second == answers[-1]
        assert (await client.get(path+"/messages")).json() == original
        assert (await client.post(path+"/drift", json=decision)).status_code == 409
        return
    if action == "late":
        await send(client, src, "回到机器学习", "好", review=None)
        assert (await client.post(path+"/drift", json=decision)).status_code == 409
        return
    async for db in app.dependency_overrides[get_db]():
        region = (await db.get(DBNode,src)).region_id
        db.add(DBFigure(id="fig",node_id=src,revision=1,version=1,spec="{}",state="{}"))
        db.add(DBFigureAnchor(figure_id="fig",version=1,source="inline",message_id=answers[1],slot=0))
        if action == "conflict":
            db.add(DBFigureAnchor(figure_id="fig",version=2,source="inline",message_id=answers[0],slot=0))
        db.add(DBPractice(id="p",node_id=src,message_id=answers[-1],source_revision="rev",number=1,
                          title="练习",revision=1,items="[]",rounds="[]",cursor=0))
        db.add(DBPracticeCase(id="case",node_id=src,message_id=answers[-1],practice_id="p",question=0,
                              figure_id="fig",framework="test",walk="[]",targets="[]",priority=0,state="{}",revision=1))
        fact = await StudyRepository(db).record(region_id=region,node_id=src,message_id=answers[-1],
            source_revision=content_revision(original[-1]["content"]),kind="practice",subject_id="p",
            version=1,operation_id="test",evidence={})
        await db.commit()
    result = await client.post(path+"/drift",json=decision)
    if action == "conflict":
        assert result.status_code == 409, result.text
        assert (await client.get(path+"/messages")).json() == original
        async for db in app.dependency_overrides[get_db]():
            assert not await db.scalar(select(DBPlacement.node_id))
        return
    assert result.status_code == 200, result.text
    dst = result.json()["nodeId"]
    assert (await client.post(path+"/drift",json=decision)).status_code == 409
    assert [x["id"] for x in (await client.get(path+"/messages")).json()] == [x["id"] for x in original[:2]+original[4:6]]
    assert [x["id"] for x in (await client.get(ROOT+dst+"/messages")).json()] == [x["id"] for x in original[2:4]+original[6:]]
    async for db in app.dependency_overrides[get_db]():
        assert await db.get(DBPlacement,dst)
        for model, pk in [(DBFigure,"fig"),(DBPractice,"p"),(DBPracticeCase,"case"),(DBStudy,fact)]:
            assert (await db.get(model,pk)).node_id == dst
        assert await db.scalar(select(DBStep.seq).where(DBStep.node_id==dst,DBStep.kind=="root"))
    timeline = await steps_of(client,region)
    moved = [s for s in timeline if s["nodeId"] == dst and s["kind"] == "root"]
    assert len(moved) == 1 and moved[0]["data"] == {
        "title":"自行车传动", "splitFrom":src, "splitQuestions":[original[2]["id"], original[6]["id"]]}
    assert len([s for s in timeline if s["kind"]=="ask"]) == 4
    if action == "rollback":
        await send(client, src, "换个角度", "另一个例子", review=None)
    if action == "changed":
        await send(client, dst, "再追问一轮", "补充内容", review=None)
    payload = {"action":"undo","proof":result.json()["undo"]}
    undo = await client.post(ROOT+dst+"/drift",json=payload)
    if action in ("changed","rollback"):
        assert undo.status_code == 409
        assert len((await client.get(ROOT+dst+"/messages")).json()) == (6 if action == "changed" else 4)
        return
    assert undo.status_code == 200, undo.text
    assert (await client.get(path+"/messages")).json() == original
    assert (await client.post(ROOT+dst+"/drift",json=payload)).status_code == 409
    async for db in app.dependency_overrides[get_db]():
        assert not await db.get(DBPlacement,dst)
        for model, pk in [(DBFigure,"fig"),(DBPractice,"p"),(DBPracticeCase,"case"),(DBStudy,fact)]:
            assert (await db.get(model,pk)).node_id == src
    assert (await steps_of(client,region))[-1]["data"]["splitBack"] == src
