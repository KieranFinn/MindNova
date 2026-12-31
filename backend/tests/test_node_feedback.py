"""作答增量、接收方与任务路由。只使用受控连接和独立数据库。"""
from dataclasses import replace
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.deps import get_llm_client, get_model_profiles, get_settings_store
from app.main import app
from domain.evidence import content_revision
from domain.model_profiles import ModelProfile, ModelProfiles
from domain.model_settings import ModelSettings
from domain.practice import INITIAL
from domain.practice_evidence import changes
from domain.study import StudyChoice
from infra.repositories import NodeRepository
from services.errors import ConflictError
from tests.conftest import create_region
from tests.test_web_illustration import HTML
from tests.test_context_native import exchange, local, inspect
from tests.test_intent import Model, start
from tests.test_practice_coach import questions, pick, endpoint
from tests.test_study_evidence import attempt


def test_feedback_needs_different_unassisted_questions():
    first = attempt(1)
    other = attempt(2)
    assert len(changes([first, other, first])) == 1
    for patch in ({"assistance":"hint"}, {"assistance":"revealed"}, {"attempt":2},
                  {"prompt":first.evidence["prompt"]}, {"questionId":first.evidence["questionId"]}):
        assert not changes([first,attempt(2,**patch)])
    assert changes([first, attempt(2, True, questionId="q1", assistance="retry")])[0][0].startswith("同题纠正")
    assert not changes([attempt(1,concept="x < 4"),attempt(2,concept="x > 4")])


async def test_three_answers_chat_then_three_more_and_revoke(db):
    region = await create_region(db)
    ctx, node = local(db), region.root_node_id
    fact = await exchange(db, node, "数量怎么合并？", "先确定初始量，再加入增量")
    store = ctx.study.store
    await store.preferences(region.id, ctx.study.receiver, True)

    async def record(i, kind="practice.answered", **extra):
        evidence = attempt(i, i>3, **extra).evidence
        if i > 3:
            evidence["prompt"] = ("总额如何计入新存款？","给水池加水，水量怎么变？","种子发芽后如何统计已有和新增的幼苗？")[i-4]
        kwargs = dict(region_id=region.id, node_id=node, message_id=fact.id, source_revision=content_revision(fact.content),
                      kind=kind, subject_id="p", version=i, operation_id=f"{kind}-{i}", evidence=evidence)
        saved = await store.record(**kwargs)
        assert await store.record(**kwargs) == saved
        return saved

    numbers = [await record(i) for i in range(1,4)]
    question = "合并增量的题我有哪些步骤需要复核？"
    first, text = await inspect(db, ctx, node, question, study=StudyChoice())
    assert set(first.study_seqs) == set(numbers) and "都出现偏差" in text
    await exchange(db, node, "有其他办法吗", "还可以列一张表。")
    latest = [await record(i) for i in range(4,7)]
    again, body = await inspect(db, ctx, node, question, study=StudyChoice())
    assert set(latest[-2:]).issubset(again.study_seqs) and "独立答对" in body
    assert len(set(again.study_seqs)) == len(again.study_seqs)
    assert (await inspect(db, ctx, node, question, study=StudyChoice(cutoff=numbers[-1])))[0].study_seqs == first.study_seqs
    await record(6, "practice.disputed")
    with pytest.raises(ConflictError):
        await ctx.study.recheck(await NodeRepository(db).get_by_id(node), (latest[-1],))
    assert latest[-1] not in (await inspect(db, ctx, node, question, study=StudyChoice()))[0].study_seqs
    await store.preferences(region.id, ctx.study.receiver, False)
    assert not (await inspect(db, ctx, node, question, study=StudyChoice()))[0].study_seqs


async def test_specific_tasks_use_the_right_recipient_once(client, monkeypatch):
    node, body = await start(client)
    del body["mode"]
    main = Model({})
    targets = {"coach":Model({"focus":1, "direction":"变式", "next":1}), "practice":Model(questions(0,INITIAL)),
               "illustration":Model(HTML)}
    default = ModelProfiles.single(ModelSettings("openai","main","http://localhost:1"))
    profiles = ModelProfiles((*default.profiles, *(ModelProfile(k,k,ModelSettings("openai",k,"http://localhost:2"))
                                                   for k in targets)), tasks={k:k for k in targets})
    app.dependency_overrides[get_llm_client] = lambda:main
    app.dependency_overrides[get_model_profiles] = lambda:profiles
    app.dependency_overrides[get_settings_store] = lambda:SimpleNamespace(load_profiles=lambda:profiles)
    monkeypatch.setattr("app.deps.client_for",lambda settings:main if settings.provider=="fake" else targets[settings.model])
    route = f"/api/v1/nodes/{node}/practices"
    response = await client.post(route,json=body)
    assert response.status_code == 200, response.text
    row = response.json()
    for i in range(3):
        row = await pick(client, route, body, row)
        dest = endpoint(route,row) + "/coach"
        req = {"modelVersion":0,"revision":row["revision"],"regionId":body["regionId"]}
        assert not (await client.post(dest, json={**req,"modelVersion":1})).json()["applied"]
        if i < 2:
            assert not (await client.post(dest,json=req)).json()["applied"]
    assert not targets["coach"].calls
    assert (await client.post(dest,json=req)).json()["applied"]
    assert targets["coach"].calls[0][0].startswith("PRACTICE_COACH_JSON\n")
    assert not (await client.post(dest,json=req)).json()["applied"]
    assert not any(t in str(targets["coach"].calls) for t in ("光源",node,row["id"]))
    response = await client.post(f"/api/v1/nodes/{node}/illustrations/studio",json={**body,"requestId":str(uuid4())})
    assert response.status_code == 200, response.text
    notes = f"/api/v1/nodes/{node}/illustration-runs/{response.json()['id']}/notes"
    scope = {"regionId":body["regionId"]}
    note = dict(kind="review", requestId=str(uuid4()), practiceId=row["id"],
                questionId=row["items"][row["orders"][0][0]]["id"], position=1,fields=[],look="观察",why="比较")
    linked = await client.post(notes, json=note, params=scope)
    assert linked.status_code == 200 and linked.json()==note, linked.text
    other = dict(note, requestId=str(uuid4()), questionId=row["items"][row["orders"][0][-1]]["id"])
    assert (await client.post(notes, json=other, params=scope)).status_code == 409
    assert (await client.get(notes, params=scope)).json()==[note]
    assert not main.calls and [len(t.calls) for t in targets.values()] == [1,1,1]
    estimate = await client.post(f"/api/v1/nodes/{node}/context/estimate",json={"includePreview":True})
    rows = estimate.json()["preview"]["runs"]
    assert [(r["label"],r["model"]) for r in rows] == [
        ("出题","practice"), ("练习分析","coach"), ("Studio 图解","illustration")]
    assert all(0 <= r["firstMs"] <= r["elapsedMs"] and r["kind"] == "api" for r in rows)
    assert not main.calls
