"""练习 → 对话 → 再练习。只用临时库和本进程记录器，网络模型不得收到材料。"""
import asyncio
from types import SimpleNamespace
from uuid import uuid4

from app.deps import get_llm_client, get_settings_store
from app.deps_study import get_embedded_intent
from app.main import app
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from infra.db import get_db
from infra.repositories.study import StudyRepository
from services.node_feedback import _brief
from tests.http_helpers import new_region
from tests.test_basis_regressions import Capture
from tests.test_intent import Model, use_model
from tests.test_node_basis import REV, ROOT, read, send, settled
from tests.test_study_evidence import attempt


class Session:
    def __init__(self, client):
        self.client = client
        self.local = Capture()
        app.dependency_overrides[get_embedded_intent] = lambda: self.local

    async def start(self):
        region = await new_region(self.client, "数量")
        self.root, self.region = region["rootNodeId"], region["id"]
        self.path = ROOT + self.root
        await self.permission(True)
        self.first = await send(self.client, self.root, "数量怎么合并？", "先确定初始量，再加入增量。")
        await settled()
        await self.record(1, 2, 3)

    async def permission(self, enabled):
        response = await self.client.put(self.path+"/study", json={
            "chat":enabled, "regionId":self.region, "modelVersion":0})
        assert response.status_code == 200 and response.json()["chat"] is enabled

    async def record(self, *numbers, dispute=False):
        async for db in app.dependency_overrides[get_db]():
            store = StudyRepository(db)
            for number in numbers:
                e = attempt(number,number>3).evidence
                if number > 3:
                    e["prompt"] = ("总额如何计入新存款？","水量又增加了多少？","种子与幼苗该怎么算？")[number-4]
                kind = "practice.disputed" if dispute else "practice.answered"
                data = dict(region_id=self.region,node_id=self.root,message_id=self.first["id"],
                            source_revision=self.first["revision"],kind=kind,subject_id="p",version=number,
                            operation_id=f"{kind}-{number}",evidence=e)
                assert await store.record(**data) == await store.record(**data)
            await db.commit()

    async def ask(self, answer):
        response = await send(self.client,self.root,"合并增量的题我有哪些步骤需要复核？",answer)
        await settled()
        return response

    def source(self, answer):
        return dict(regionId=self.region,modelVersion=0,localRevision=REV,
                    messageId=answer["id"],revision=answer["revision"])

    async def access(self, answer, proof):
        result = await self.client.post(self.path+"/intent/access", json={**self.source(answer),"proof":proof})
        assert result.status_code == 200
        return result.json()

    async def predict(self, answer, kind, **kwargs):
        body = dict(**self.source(answer),requestId=str(uuid4()))
        body.update(kwargs)
        node = self.root
        action = "/intent"
        if kind in ("name","opening"):
            body.update(origin=dict(nodeId=node,messageId=body.pop("messageId"),revision=body.pop("revision")),
                        purpose=kind,title="数量")
            if kind == "opening":
                body["title"] = "计时"
                new = await self.client.post("/api/v1/regions/"+self.region+"/roots",json={"title":"计时"})
                node = new.json()["id"]
            action += "/idea"
        else:
            body["mode"] = kind
        return await self.client.post(ROOT+node+action,json=body)


async def test_incremental_evidence_for_all_predictions_and_recall(client):
    flow = Session(client)
    await flow.start()
    early = await flow.ask("比较初始量和新增量，再按单位相加。")
    original = early["context"]["studySeqs"]
    assert len(original) == len(set(original)) == 3
    await flow.record(4,5,6)
    latest = await flow.ask("现在先算初始量，再检查总和。")
    seqs = latest["context"]["studySeqs"]
    assert len(seqs) == len(set(seqs)) and len(set(seqs) - set(original)) == 3
    note = (await read(flow.root))[0]
    assert note.seq == latest["seq"] and note.initial == "数量怎么合并？"
    assert len(flow.local.calls) == 3
    for index, row, expected in [(1, early, "不同题都出现偏差"),(2, latest, "不同题独立答对")]:
        signals = [{"考点":"合并增量","观察":expected}]
        assert flow.local.calls[index]["练习反馈"] == signals
        for kind in ("chat","branches","name", *(["opening"] if index == 2 else [])):
            key = str(uuid4())
            result = await flow.predict(row, kind, requestId=key)
            # 早先回答不再是新思路的当前位置
            if index == 1 and kind == "name":
                assert result.status_code == 409
                continue
            assert result.status_code == 200, result.text
            proof = result.json()["studyProof"]
            assert await flow.access(row, proof)
            data = flow.local.inputs[-1]["节点"]
            assert data["练习反馈"] == signals
            assert "合并次数" in data["思考轨迹"][-1]
            assert all(word not in str(data) for word in ("仓库", "选项", "水桶", "存款", "应合并"))
            if kind == "chat":
                calls = len(flow.local.inputs)
                assert (await flow.predict(row,kind,requestId=key)).json() == result.json()
                assert len(flow.local.inputs) == calls
        if index == 1:
            early_proof = proof
    await flow.record(6,dispute=True)
    assert await flow.access(early,early_proof)
    assert not await flow.access(latest,proof)
    assert (await flow.predict(latest,"chat")).status_code == 409
    await flow.permission(False)
    assert not await flow.access(early,early_proof)


async def test_latest_predictions_see_new_practice_without_another_chat(client):
    flow = Session(client)
    await flow.start()

    async def check(row, label, delta=None):
        for kind in ("chat", "name", "branches"):
            response = await flow.predict(row,kind)
            assert response.status_code == 200, response.text
            sent = flow.local.inputs[-1]["节点"]
            assert sent["练习反馈"] == [{"考点":"合并增量", "观察":label, **({"变化":delta} if delta else {})}]
            assert all(word not in str(sent) for word in ("存款", "选项", "仓库", "水桶", "种子与幼苗"))
        return response.json()["studyProof"]

    # 第一个回答没有引用练习，三次作答也没有触发模型。
    assert not flow.first["context"].get("studySeqs") and len(flow.local.calls) == 1 and not flow.local.inputs
    await check(flow.first, "不同题都出现偏差")
    current = await flow.ask("区分初始量和增量。")
    before = await check(current, "不同题都出现偏差")
    at_three = await read(flow.root)
    await flow.record(4,5,6)
    assert (await read(flow.root)) == at_three
    assert len(flow.local.calls) == 2 and len(flow.local.inputs) == 6
    assert not await flow.access(current, before)
    refreshed = await check(current, "不同题独立答对", "新增3次作答，此前不同题都出现偏差")
    assert refreshed != before and await flow.access(current, refreshed)
    await flow.record(4,5,6)
    assert await flow.access(current, refreshed)
    # 更新反馈不修改旧分支的背景。下一轮之后，回读该回答只使用原回执里的三题。
    await flow.ask("只讨论新的一轮。")
    historical = await flow.predict(current, "branch", selection="初始量和增量")
    assert historical.status_code == 200, historical.text
    assert flow.local.inputs[-1]["节点"]["练习反馈"] == [{"考点":"合并增量","观察":"不同题都出现偏差"}]
    assert not await flow.access(current, refreshed)


async def test_uncited_practice_never_enters_a_remote_prediction_or_new_topic(client):
    flow = Session(client)
    await flow.start()
    current = await flow.predict(flow.first, "chat")
    assert "练习反馈" in flow.local.inputs[-1]["节点"]
    await flow.permission(False)
    assert not await flow.access(flow.first,current.json()["studyProof"])
    assert (await flow.predict(flow.first,"chat")).status_code == 200
    assert "练习反馈" not in str(flow.local.inputs[-1])
    await flow.permission(True)
    other = await send(client,flow.root,"换个话题，聊聊季节。","四季更替。")
    await settled()
    assert (await flow.predict(other,"chat")).status_code == 200
    assert "练习反馈" not in str(flow.local.inputs[-1])
    remote = Model({"completion":"还有别的方法吗？"})
    app.dependency_overrides[get_embedded_intent] = lambda: None
    use_model(remote)
    for kind in ("chat", "branches"):
        remote.reply = {"completion":"还有别的方法吗？"} if kind == "chat" else {"branches":[]}
        result = await flow.predict(flow.first,kind,localRevision=None)
        assert result.status_code == 200, result.text
    assert len(remote.calls) == 2 and "练习反馈" not in str(remote.calls)


async def test_revocation_receiver_and_no_paid_fallback(client):
    flow = Session(client)
    await flow.start()
    answer = await flow.ask("仅限练习所在的节点。")
    key = str(uuid4())
    first = await flow.predict(answer, "chat", requestId=key)
    assert first.status_code == 200, first.text
    proof = first.json()["studyProof"]
    await flow.permission(False)
    assert not await flow.access(answer,proof)
    for kind in ("chat", "branches", "name"):
        denied = await flow.predict(answer,kind)
        assert denied.status_code == 409
    assert (await flow.predict(answer,"chat",requestId=key)).status_code == 409
    assert len(flow.local.inputs) == 1
    await flow.permission(True)
    assert await flow.access(answer,proof)
    profiles = ModelProfiles.single(ModelSettings("openai","different","http://127.0.0.1:1"))
    app.dependency_overrides[get_settings_store] = lambda: SimpleNamespace(load_profiles=lambda:profiles)
    await flow.permission(True)
    assert not await flow.access(answer,proof)
    remote = Model({"completion":"不该发送"})
    app.dependency_overrides[get_embedded_intent] = lambda: None
    app.dependency_overrides[get_llm_client] = lambda: remote
    for kind in ("chat", "branches", "name"):
        response = await flow.predict(answer,kind,localRevision=None)
        assert response.status_code == 409
    assert not remote.calls


async def test_revoked_before_completion_cannot_overwrite_or_pass_through(client):
    flow = Session(client)
    await flow.start()
    before = await read(flow.root)
    flow.local.wait.clear()
    flow.local.started.clear()
    try:
        first = await send(client,flow.root,"合并增量的题我有哪些步骤需要复核？","这轮明确引用了练习。")
        assert first["context"]["studySeqs"]
        await asyncio.wait_for(flow.local.started.wait(),3)
        await flow.permission(False)
    finally:
        flow.local.wait.set()
        await settled()
    assert await read(flow.root) == before
    await flow.permission(True)
    second = await send(client,flow.root,"继续刚才的解释","间接含练习内容。")
    await settled()
    assert second["context"]["audit"].get("studyLinked")
    await flow.permission(False)
    assert (await flow.predict(second,"chat")).status_code == 409
    safe = await send(client,flow.root,"继续分析数量。","只使用普通对话材料。",skipStudy=True)
    await settled()
    assert "练习反馈" not in flow.local.calls[-1] and "间接含" not in str(flow.local.calls[-1])
    assert (await flow.predict(safe,"chat")).status_code == 200


async def test_dispute_removes_old_chain_but_not_fresh_turns(client):
    flow = Session(client)
    await flow.start()
    previous = await flow.ask("按较早的作答比较初始量和增量。")
    disputed = previous["context"]["studySeqs"][-1]
    indirect = await flow.ask("补充一条先前的观察。")
    await flow.record(3, dispute=True)
    await flow.record(4, 5, 6)
    fresh = await flow.ask("重新核对没有争议的练习。")
    trace = fresh["context"]
    assert trace["studySeqs"] and disputed not in trace["studySeqs"]
    used = {item.get(k) for item in trace["audit"]["items"] for k in ("messageId", "peerMessageId")}
    assert used.isdisjoint({previous["id"], indirect["id"]})
    assert (await flow.predict(fresh, "chat")).status_code == 200
    assert "先前的观察" not in str(flow.local.inputs[-1])
    assert (await read(flow.root))[0].seq == fresh["seq"]


async def test_inflight_result_is_not_delivered_after_revocation(client):
    flow = Session(client)
    await flow.start()
    row = await flow.ask("单独核对增量。")
    predict = flow.local.predict

    async def delayed(*args):
        result = await predict(*args)
        await flow.permission(False)
        return result

    flow.local.predict = delayed
    key = str(uuid4())
    for _ in range(2):
        response = await flow.predict(row, "chat", requestId=key)
        assert response.status_code == 409 and "还能怎么比较" not in response.text
    assert len(flow.local.inputs) == 1


def test_no_mastery_label_on_assistance_or_repeat():
    first = attempt(1)
    for mode, label in (("retry","同题纠正"),("hint","有提示"),("revealed","看过解析")):
        other = attempt(2, True, assistance=mode, questionId="q1" if mode == "retry" else "q2")
        summary = _brief([first, other, other])
        assert len(summary) == 1 and label in summary[0][1]
