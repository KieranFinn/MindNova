"""C02 逐次授权，严格绑定这一个胶囊、问题、区域和所勾选的原文版本。"""

import asyncio
import json

import pytest

from app.config import settings
from app.deps import get_llm_client, get_model_profiles
from app.main import app
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from infra.llm_client import FakeLLMClient
from tests.http_helpers import ask, new_region
from tests.merge_helpers import call, everything, forbid, new_id, watch
from tests.test_capsule_returns import adopt, sql, withdraw
from tests.test_capsules import URL, new_capsule

QUESTION = "梯度要怎么调"


async def cards_in(client, name, words):
    src = await new_region(client, name)
    node = src["rootNodeId"]
    for word in words:
        answer = await ask(client, node, f"梯度 {word}")
        await call(client, "POST", f"/nodes/{node}/knowledge", messageId=answer["id"])
    return src, await call(client, "GET", f"/nodes/{node}/knowledge")


async def preview(client, node, source, question=QUESTION, **kw):
    return await call(client, "POST", f"/capsules/{node}/references/preview", question=question, regionId=source["id"], **kw)


def select(preview, *cards):
    return {"referenceDraftId": preview["draftId"], "selectedIds": [card["id"] for card in cards]}


async def prepare(client):
    source, cards = await cards_in(client, "来源", ["梯度卡甲", "梯度卡乙"])
    node = (await new_capsule(client))["id"]
    return source, cards, node, select(await preview(client, node, source), cards[0])


async def submit(client, node, content=QUESTION, **kw):
    return await client.post(f"/api/v1/nodes/{node}/messages?stream=v2", json={"content": content, **kw})


async def test_c02_model_sees_only_confirmed_material_once_and_receipts_agree(client):
    source, cards, node, _ = await prepare(client)
    other, _ = await cards_in(client, "另一区域", ["梯度卡丙"])
    before = await everything()
    forbid("预览及预算不调用模型")
    choices = await preview(client, node, source)
    assert choices["regionName"] == source["name"] and other["name"] not in str(choices)
    assert {item["id"] for item in choices["items"]} == {c["id"] for c in cards}
    first = select(choices, cards[0])
    estimate = await call(client, "POST", f"/nodes/{node}/context/estimate", question=QUESTION, **first)
    assert [(p["kind"], p["count"]) for p in estimate["parts"]] == [("question", 1), ("reference", 1)]
    assert estimate["parts"][1]["title"] == source["name"]
    assert await everything() == before
    model = watch()
    request = new_id()
    reply = await submit(client, node, requestId=request, **first)
    assert "event: done" in reply.text, reply.text
    assert len(model.seen) == 1 and "梯度卡甲" in model.seen[0]
    assert "梯度卡乙" not in model.seen[0] and "梯度卡丙" not in model.seen[0]
    assert "资料" in model.seen[0] and source["name"] in model.seen[0]
    trace = json.loads(reply.text.split("event: done")[1].split("data: ")[1].splitlines()[0])["context"]
    saved = await call(client, "GET", f"/nodes/{node}/messages")
    recovery = await call(client, "GET", f"/nodes/{node}/requests/{request}")
    assert trace == saved[-1]["context"] == recovery[-1]["context"]
    assert trace["referenceIds"] == [cards[0]["id"]] and trace["used"] == estimate["used"]
    assert trace["knowledgeIds"] == [] and "梯度卡甲" not in str(saved)
    assert (await call(client, "GET", "/capsules"))[0]["hasReferences"]
    assert "event: done" in (await submit(client, node, requestId=request, **first)).text
    assert len(model.seen) == 1, "同一个请求只做一次"
    assert (await submit(client, node, **first)).status_code == 409
    next_turn = await ask(client, node, QUESTION)
    assert not next_turn["context"].get("referenceIds") and "梯度卡甲" not in model.seen[-1]
    assert await call(client, "GET", f"/nodes/{node}/knowledge") == []


@pytest.mark.parametrize("switch", ["node", "question", "empty", "duplicate", "foreign", "many", "missing", "card", "answer", "region", "adopt", "return"])
async def test_c02_recheck_before_accepting_or_spending(client, switch):
    source, cards, node, selected = await prepare(client)
    question = QUESTION
    status = 409
    if switch == "node":
        node = (await new_capsule(client))["id"]
    elif switch == "question":
        question += "？"
    elif switch == "empty":
        selected["selectedIds"] = []
        status = 422
    elif switch == "duplicate":
        selected["selectedIds"] *= 2
        status = 422
    elif switch == "foreign":
        _, elsewhere = await cards_in(client, "其他", ["梯度卡丁"])
        selected["selectedIds"] = [elsewhere[0]["id"]]
        status = 422
    elif switch == "many":
        selected["selectedIds"] += [new_id() for _ in range(3)]
        status = 422
    elif switch == "missing":
        del selected["referenceDraftId"]
        status = 422
    elif switch == "card":
        await call(client, "DELETE", f"/nodes/{source['rootNodeId']}/knowledge/{cards[0]['id']}")
    elif switch == "answer":
        await sql("UPDATE messages SET content='新原文' WHERE id=:id", id=cards[0]["sourceMessageId"])
    elif switch == "region":
        await call(client, "DELETE", f"/regions/{source['id']}")
    else:
        adopted = await adopt(client, await new_region(client), node)
        if switch == "return":
            assert (await withdraw(client, adopted)).status_code == 200
    before = await everything()
    forbid("失效的选择不能外发")
    response = await submit(client, node, question, **selected)
    assert response.status_code == status, response.text
    assert await everything() == before


async def test_c02_mandatory_cards_cannot_be_dropped_for_budget(client, monkeypatch):
    _, _, node, selected = await prepare(client)
    url = f"/nodes/{node}/context/estimate"
    full = await call(client, "POST", url, question=QUESTION, **selected)
    monkeypatch.setattr(settings, "max_context_tokens", full["used"] - 1)
    short = await call(client, "POST", url, question=QUESTION, **selected)
    assert short["missing"] == 1 and short["used"] == full["used"]
    forbid("超出预算不能发送")
    response = await submit(client, node, **selected)
    assert response.status_code == 422 and "1" in response.text
    assert not await call(client, "GET", f"/nodes/{node}/messages")


async def test_c02_interrupted_retry_requires_fresh_authorization(client):
    source, cards, node, _ = await prepare(client)
    question = QUESTION + "[模拟中断]"
    first = select(await preview(client, node, source, question), cards[0])
    request = new_id()
    response = await submit(client, node, question, requestId=request, **first)
    assert "event: error" in response.text
    model = watch({"资料": "恢复好了"})
    for expired in ({}, first):
        retry = await submit(client, node, question, requestId=request, **expired)
        assert retry.status_code == 409
    assert not model.seen
    new = select(await preview(client, node, source, question), cards[0])
    assert "event: done" in (await submit(client, node, question, requestId=request, **new)).text
    assert "梯度卡甲" in model.seen[0] and "梯度卡乙" not in model.seen[0]
    saved = await call(client, "GET", f"/nodes/{node}/messages")
    assert len(saved) == 2 and saved[1]["content"] == "恢复好了"


async def test_c02_block_move_only_while_using_references(client):
    source, _, node, selected = await prepare(client)
    started, release = asyncio.Event(), asyncio.Event()

    class Slow(FakeLLMClient):
        async def chat_stream(self, messages, json_output=False):
            started.set()
            await release.wait()
            yield "已经结束"

    app.dependency_overrides[get_llm_client] = Slow
    sending = asyncio.create_task(submit(client, node, **selected))
    try:
        await asyncio.wait_for(started.wait(), 3)
        refused = await client.post(f"{URL}/{node}/adopt", json={"regionId": source["id"]})
        assert refused.status_code == 409 and "参考" in refused.text
    finally:
        release.set()
        reply = await sending
    assert "event: done" in reply.text
    refused = await client.post(f"{URL}/{node}/adopt", json={"regionId": source["id"]})
    assert refused.status_code == 409 and "确认" in refused.text
    done = await call(client, "POST", f"/capsules/{node}/adopt", regionId=source["id"], confirmReferences=True)
    assert done["regionId"] == source["id"]
    request = new_id()
    for _ in range(2):
        assert (await withdraw(client, done, requestId=request)).json()["hasReferences"]


async def test_c02_new_capsule_is_created_only_after_question_and_material_are_ready(client, monkeypatch):
    source, cards = await cards_in(client, "首问资料", ["梯度甲"])
    n = new_id()
    before = await everything()
    choice = select(await preview(client, n, source, starting=True), cards[0])
    estimate = await call(client, "POST", f"/nodes/{n}/context/estimate", question=QUESTION, starting=True, **choice)
    assert [part["kind"] for part in estimate["parts"]] == ["question", "reference"]
    assert await everything() == before, "预览和估算不能提前新建或挤掉队尾胶囊"
    body = {"id": n, "title": "第一问", "question": QUESTION, **choice}
    with monkeypatch.context() as low:
        low.setattr(settings, "max_context_tokens", estimate["used"] - 1)
        await call(client, "POST", "/capsules", 422, **body)
    await call(client, "POST", "/capsules", 409, **(body | {"question": "另一个问题"}))
    assert await everything() == before
    assert (await call(client, "POST", "/capsules", **body))["id"] == n
    model = watch()
    assert "event: done" in (await submit(client, n, **choice)).text
    assert len(model.seen) == 1 and "梯度甲" in model.seen[0]
    assert (await submit(client, n, **choice)).status_code == 409


async def test_c02_preview_is_valid_for_one_turn_even_if_another_window_asks_first(client):
    _, _, node, choice = await prepare(client)
    await ask(client, node, "先发了别的问题")
    forbid("上次选的资料不可延用")
    assert (await submit(client, node, **choice)).status_code == 409


async def test_c02_local_preview_cannot_be_used_after_changing_to_remote_model(client):
    source, _, node, choice = await prepare(client)
    forbid("远程模型未获得授权")
    remote = ModelSettings("openai", "外部模型", "https://example.invalid/internal-api", "test-only")
    app.dependency_overrides[get_model_profiles] = lambda: ModelProfiles.single(remote)
    data = await preview(client, node, source)
    assert data["remote"] and data["recipient"] == "外部模型 · https://example.invalid"
    assert "test-only" not in str(data) and "internal-api" not in str(data)
    assert (await submit(client, node, **choice)).status_code == 409
    assert not await call(client, "GET", f"/nodes/{node}/messages")
