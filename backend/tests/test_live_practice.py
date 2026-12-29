"""隔离库中走完整的交卷入口。题卡与回答使用固定材料，核对预测实际收到的反馈。"""
from uuid import uuid4

from app.deps import get_model_profiles
from app.main import app
from domain.practice import INITIAL
from tests.http_helpers import new_region
from tests.test_intent import Model, use_model
from tests.test_node_basis import ROOT, send, settled
from tests.test_practice_coach import endpoint, more, questions
from tests.test_practice_intent import Session


async def answer_three(client, node, region, source, row=None):
    url = ROOT + node + "/practices"
    body = dict(regionId=region, messageId=source["id"], revision=source["revision"],
                modelVersion=0, requestId=str(uuid4()))

    async def batch(start, count, request):
        deck = questions(start, count)
        for item in deck["items"]:
            item["topic"] = "合并增量"
        use_model(Model(deck))
        try:
            result = await client.post(url, json=request)
            assert result.status_code == 200, result.text
            return result.json()
        finally:
            app.dependency_overrides.pop(get_model_profiles)

    correct = row is not None
    if not row:
        row = await batch(0, INITIAL, body)
    for _ in range(3):
        item = row["items"][row["orders"][0][row["cursor"]]]
        option = item["options"][(item["correct"] + int(not correct)) % len(item["options"])]
        data = dict(kind="pick", regionId=region, revision=row["revision"], requestId=str(uuid4()),
                    questionId=item["id"], optionId=option["id"])
        result = await client.put(endpoint(url, row), json=data)
        assert result.status_code == 200, result.text
        row = result.json()
        if row["cursor"] == 1:
            row = await batch(INITIAL, 2, more(body, row, size=2))
    return row


async def test_same_deck_updates_all_local_inputs_without_another_answer(client):
    session = Session(client)
    region = await new_region(client, "数量")
    session.root, session.region = region["rootNodeId"], region["id"]
    session.path = ROOT + session.root
    await session.permission(True)
    first = await send(client, session.root, "怎样合并增量？", "在初始量上加入新增量。")
    await settled()
    half = await answer_three(client, session.root, session.region, first)
    current = await session.ask("区分初始量和增量。")
    assert len(current["context"]["studySeqs"]) == 3
    before = await session.predict(current, "chat")
    proof = before.json()["studyProof"]
    done = await answer_three(client, session.root, session.region, first, half)
    assert half["id"] == done["id"] and done["cursor"] == 6
    assert len(session.local.calls) == 2 and len(session.local.inputs) == 1
    result = await client.post(session.path + "/intent/access", json={
        **session.source(current), "proof": proof, "detectChanges": True})
    updated = result.json()["changed"]
    assert updated != proof
    for kind in ("chat", "name", "branches"):
        result = await session.predict(current, kind)
        assert result.status_code == 200 and result.json()["studyProof"] == updated
        assert session.local.inputs[-1]["节点"]["练习反馈"] == [
            {"考点": "合并增量", "观察": "不同题独立答对", "变化": "新增3次作答，此前不同题都出现偏差"}]


async def test_each_action_changes_local_version_without_a_quota_or_repeated_inference(client):
    session = Session(client)
    region = await new_region(client, "总量")
    session.root, session.region = region["rootNodeId"], region["id"]
    session.path = ROOT + session.root
    await session.permission(True)
    session.first = await send(client, session.root, "总量怎么求？", "合并增量与原有的量。")
    await settled()
    first = session.first

    async def probe(**kwargs):
        response = await client.post(session.path + "/intent/access", json={
            **session.source(first), "detectChanges": True, **kwargs})
        assert response.status_code == 200
        return response.json()

    assert await probe() is False
    old = (await session.predict(first, "chat")).json()["studyProof"]
    await session.record(1)
    after_one = (await probe(proof=old))["changed"]
    assert after_one != old and await probe() == {"changed": after_one}
    assert await probe(detectChanges=False) is False
    assert len(session.local.inputs) == 1
    payload = await session.predict(first, "chat", automatic=True, withFirst=True, withDirections=True)
    assert payload.status_code == 200 and payload.json()["studyProof"] == after_one
    assert session.local.inputs[-1]["节点"]["练习反馈"] == [
        {"考点": "合并增量", "观察": "本题有偏差，待核对"}]
    await session.record(1)
    assert await probe(proof=after_one) is True
    await session.record(2)
    assert (await probe(proof=after_one))["changed"] != after_one
    await session.permission(False)
    assert await probe(proof=after_one) is False and await probe() is False
    assert len(session.local.inputs) == 2 and len(session.local.calls) == 1
