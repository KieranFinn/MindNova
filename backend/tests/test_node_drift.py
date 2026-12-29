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
    assert add(6, same, "梯度是什么？", "主线").drift.first == ""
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


async def scenario(client):
    local = Review()
    app.dependency_overrides[get_embedded_intent] = lambda:local
    root = (await new_region(client))["rootNodeId"]
    path = ROOT + root
    turns = []
    for q in ("机器如何学习？", "自行车换挡为什么省力？", "哈哈", "那后轮齿轮有什么影响？"):
        answer = await send(client, root, q, "答复"+q)
        await settled()
        turns.append(answer["id"])
        view = (await client.get(path + "/drift", params={"message":answer["id"]})).json()
        if len(turns) == 2:
            assert view.get("stage") == 1, (view, local.calls, await read(root))
            assert (await client.post(path+"/drift",json={"action":"accept","proof":view["proof"]})).status_code == 409
    assert len(local.calls) == 4 and local.calls[-1].get("待观察方向") == "自行车传动", local.calls
    assert view["stage"] == 2 and view["event"] == turns[-1], view
    return path, turns, {"proof":view["proof"],"action":"accept"}


@pytest.mark.parametrize("action", ["accept", "dismiss", "conflict", "late", "changed", "rollback"])
async def test_move_two_turns(client, action):
    path, answers, decision = await scenario(client)
    src = path.split("/")[-1]
    original = (await client.get(path+"/messages")).json()
    if action == "dismiss":
        result = await client.post(path+"/drift", json={**decision,"action":"dismiss"})
        assert result.status_code == 200, result.text
        assert not (await read(src))[0].drift.first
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
