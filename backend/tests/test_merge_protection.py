"""M02–M05 对话范围、付费前后再核对和来源生命周期。"""

import asyncio

import pytest

from app.deps import get_llm_client
from app.main import app
from domain import merge as rules
from domain.capsule import CAPSULES
from infra.llm_client import FakeLLMClient
from tests.http_helpers import ask
from tests.merge_helpers import call, everything, forbid, merge, new_id, nodes_of, pick, preview, two, watch
from tests.test_capsules import new_capsule
from tests.test_operations import hold


async def test_different_intents_sharing_a_source_do_not_pay_twice_or_block_disjoint_work(client):
    region, a, b = await two(client)
    third = next(key for key in await nodes_of(client, region) if key not in (a, b))
    fourth = (await call(client, "POST", f"/regions/{region}/roots", title="其他方向"))["id"]
    await ask(client, fourth, "再看看另一个例子")
    path = f"/regions/{region}/merges/apply"

    async def make_order(left, right, question):
        options = await preview(client, region, left, right)
        return {"id": new_id(), "nodeId": new_id(), "draftId": options["draftId"],
                "selectedIds": ["a1", "b1"], "question": question}

    first = await make_order(a, b, "先对比方法")
    reverse = await make_order(b, a, "反过来对比")
    partial = await make_order(third, a, "只共享一个来源")
    separate = await make_order(third, fourth, "独立的问题")
    held = hold()
    running = asyncio.create_task(call(client, "POST", path, **first))
    try:
        await asyncio.wait_for(held.asked.wait(), 5)
        later = watch()
        for other in (reverse, partial):
            denied = await asyncio.wait_for(call(client, "POST", path, 409, **other), 5)
            assert denied["detail"]["code"] == "merge_source_busy"
        assert not later.seen
        done = await asyncio.wait_for(call(client, "POST", path, **separate), 5)
        assert done["question"] == separate["question"] and len(later.seen) == 1
    finally:
        held.go.set()
        winner = await asyncio.wait_for(running, 5)
    assert winner["question"] == first["question"] and held.calls == 1
    forbid("已完成的从持久记录恢复，已冲突的也不能再次调用")
    assert await call(client, "POST", path, **first) == winner
    await call(client, "POST", path, 409, **reverse)


async def test_aborted_merge_releases_both_sources_and_preserves_the_other_draft(client):
    region, a, b = await two(client)
    path = f"/regions/{region}/merges/apply"
    drafts = [await preview(client, region, a, b) for _ in range(2)]
    first, other = [{"id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": ["a1", "b1"]}
                    for draft in drafts]
    held = hold()
    running = asyncio.create_task(call(client, "POST", path, 409, **first))
    try:
        await asyncio.wait_for(held.asked.wait(), 5)
        forbid("占用中不能第二次付费")
        await asyncio.wait_for(call(client, "POST", path, 409, **other), 5)
    finally:
        await call(client, "POST", f"/operations/{first['id']}/cancel")
        await asyncio.wait_for(running, 5)
    model = watch()
    assert (await call(client, "POST", path, **other))["id"] == other["id"]
    assert len(model.seen) == 1 and held.closed


async def test_narrowing_the_two_sources_sends_only_those_turns_and_binds_the_operation(client):
    region, a, b = await two(client)
    first = await preview(client, region, a, b)
    choose = {"mode": "model", "previousDraftId": first["draftId"], "requestId": new_id(), "recentTurns": [1, 2]}
    model = watch()
    data = await preview(client, region, a, b, **choose)
    assert data["sources"] == [
        {"nodeId": a, "turns": 2, "turnsRead": 1}, {"nodeId": b, "turns": 2, "turnsRead": 2},
    ]
    text, = model.seen
    assert "秘密甲" in text and "秘密乙" in text and "梯度噪声" in text
    assert "步长太大" not in text and "先随便聊聊" not in text
    assert all(quote["seq"] > 2 for option in data["options"] if option["nodeId"] == a for quote in option["quotes"])
    forbid("不能隐式重新支付或扩大授权范围")
    assert await preview(client, region, a, b, **choose) == data
    rejected = await preview(client, region, a, b, 409, **(choose | {"recentTurns": [2, 2]}))
    assert rejected["detail"]["code"] == "request_reused"
    for limits in ([0, 1], [1], [1, 2, 3], ["1", 2], [True, 2]):
        await preview(client, region, a, b, 422, mode="model", recentTurns=limits)
    await preview(client, region, a, b, 422, mode="local", recentTurns=[1, 1])


async def test_even_one_oversized_turn_is_not_sent(client, monkeypatch):
    region, a, b = await two(client)
    monkeypatch.setattr(rules, "MAX_READING", 1)
    forbid("最后一轮也不能直接突破发送上限")
    issue = await preview(client, region, a, b, 409, mode="model")
    assert "最近一轮太长" in issue["detail"]
    assert (await preview(client, region, a, b))["options"]


async def test_deleted_knowledge_and_reused_result_id_are_checked_before_spending(client):
    region, a, b = await two(client)
    answer = next(m for m in await call(client, "GET", f"/nodes/{a}/messages") if m["role"] == "assistant")
    card, = await call(client, "POST", f"/nodes/{a}/knowledge", messageId=answer["id"])
    draft = await preview(client, region, a, b)
    assert draft["options"][0]["kind"] == "knowledge"
    body = {"draftId": draft["draftId"], "selectedIds": ["a1", "b1"]}
    path = f"/regions/{region}/merges/apply"
    forbid("已占用的节点编号和已被删除的资料都不能开始融合")
    await call(client, "POST", path, 409, id=new_id(), nodeId=b, **body)
    await call(client, "DELETE", f"/nodes/{a}/knowledge/{card['id']}")
    before = await everything()
    await call(client, "POST", path, 409, id=new_id(), nodeId=new_id(), **body)
    assert before == await everything()


async def test_raw_capsule_pseudo_region_is_never_a_source(client):
    a, b = (await new_capsule(client, "一"))["id"], (await new_capsule(client, "二"))["id"]
    for key in (a, b):
        await ask(client, key, "胶囊材料不能直接融合")
    forbid("临时队列不能充当研究区域")
    for mode in ("local", "model"):
        denied = await preview(client, CAPSULES, a, b, 422, mode=mode)
        assert "收纳" in denied["detail"]


@pytest.mark.parametrize("action", ["edit", "merge"])
async def test_a_late_distillation_cannot_publish_over_new_messages_or_a_completed_merge(client, action):
    region, a, b = await two(client)
    first = await preview(client, region, a, b)
    calls = []

    class Paused(FakeLLMClient):
        async def chat_stream(self, messages, json_output=False):
            calls.append(1)
            watch()
            if action == "edit":
                await ask(client, a, "后来的消息")
            else:
                await merge(client, region, a, b)
            async for chunk in super().chat_stream(messages, json_output):
                yield chunk

    app.dependency_overrides[get_llm_client] = lambda: Paused(chunk_delay=0)
    await preview(client, region, a, b, 409, mode="model", previousDraftId=first["draftId"])
    assert calls == [1]
    nodes = await nodes_of(client, region)
    assert sum(bool(row["mergeId"]) for row in nodes.values()) == int(action == "merge")


async def test_recovering_a_paid_preview_after_source_deletion_never_returns_cached_text(client):
    region, a, b = await two(client)
    ticket = {"mode": "model", "requestId": new_id()}
    await preview(client, region, a, b, **ticket)
    await call(client, "DELETE", f"/nodes/{a}")
    forbid("旧预览丢失不能重试外发")
    denied = await preview(client, region, a, b, 404, **ticket)
    assert "秘密甲" not in str(denied) and "步长太大" not in str(denied)


async def test_non_object_points_and_invalid_unicode_are_not_published(client):
    region, a, b = await two(client)
    points = {
        "a": [None, 9, {"text": "坏\ud800字符", "refs": ["a1"]}, {"text": "可用", "refs": ["a1", "a2"]}],
        "b": [{"text": "有出处", "refs": ["b1"]}],
    }
    watch({"MERGE_POINTS_JSON": points})
    await preview(client, region, a, b, 422, mode="model")
    points["a"][2]["text"] = "无效\u0000字符"
    distilled = await preview(client, region, a, b, mode="model")
    assert [(o["text"], len(o["quotes"])) for o in distilled["options"]] == [("可用", 2), ("有出处", 1)]
    local = await preview(client, region, a, b)
    watch({"MERGE_JSON": {"title": "标题", "sections": [{"text": "非法\u0000字符", "refs": ["a1"]}]}})
    await call(client, "POST", f"/regions/{region}/merges/apply", 422, id=new_id(), nodeId=new_id(),
               draftId=local["draftId"], selectedIds=pick(local, "步长", "梯度噪声"))


async def test_after_dissolution_and_deletion_only_live_sources_have_references(client):
    region, a, b = await two(client)
    made = await merge(client, region, a, b)
    result = made["resultId"]
    answer = await ask(client, result, "从融合节点继续")
    child = (await call(client, "POST", f"/nodes/{result}/children", title="新分支", forkMessageId=answer["id"]))["id"]
    await ask(client, child, "分叉后的提问")
    original = {key: await call(client, "GET", f"/nodes/{key}/messages") for key in (result, child)}
    path = f"/regions/{region}/merges/{made['id']}"
    await call(client, "POST", path + "/dissolve")
    for source in (a, b):
        await ask(client, source, "消解后仍可提问")
    await call(client, "DELETE", f"/nodes/{a}")
    shown = await call(client, "GET", path)
    assert not shown["active"] and shown["sources"] == [{"nodeId": a, "title": None}, {"nodeId": b, "title": "小批量"}]
    assert [s["text"] for s in shown["sections"]] == [s["text"] for s in made["sections"]]
    assert {q["nodeId"] for s in shown["sections"] for q in s["quotes"]} == {b}
    assert {key: await call(client, "GET", f"/nodes/{key}/messages") for key in original} == original
    assert (await nodes_of(client, region))[child]["parentId"] == result


async def test_old_window_can_recover_completed_answers_but_cannot_retry_or_reuse_frozen_sources(client):
    region, a, b = await two(client)
    path = f"/api/v1/nodes/{a}/messages?stream=v2"
    completed = {"content": "已完成的这一问", "requestId": new_id()}
    retry = {"content": "这次[模拟中断]", "requestId": new_id()}
    assert "event: done" in (await client.post(path, json=completed)).text
    assert "event: error" in (await client.post(path, json=retry)).text
    target = (await call(client, "POST", f"/regions/{region}/roots", title="可用的起点"))["id"]
    answer = await ask(client, target, "还可继续分支吗")
    empty = (await call(client, "POST", f"/regions/{region}/roots", title="未开启"))["id"]
    merged = await merge(client, region, a, b)
    result = merged["resultId"]
    born = await ask(client, result, "结果照常可以分支")
    before = await everything()
    forbid("来源冻结后不得重做生成，旧结果仍可取回")
    assert "event: done" in (await client.post(path, json=completed)).text
    assert (await client.post(path, json=retry)).status_code == 409
    for source in [a, b, result, empty]:
        await call(client, "POST", f"/regions/{region}/extensions", 409, id=new_id(), targetId=target, sourceId=source,
                   forkMessageId=answer["id"], title="不可延伸")
    assert await everything() == before
    child = await call(client, "POST", f"/nodes/{result}/children", title="普通分支", forkMessageId=born["id"])
    assert child["parentId"] == result


async def test_knowledge_extraction_finishing_after_a_merge_cannot_add_a_card(client):
    region, a, b = await two(client)
    source = next(m for m in await call(client, "GET", f"/nodes/{a}/messages") if m["role"] == "assistant")

    class Paused(FakeLLMClient):
        async def chat_stream(self, messages, json_output=False):
            watch()
            await merge(client, region, a, b)
            async for chunk in super().chat_stream(messages, json_output):
                yield chunk

    app.dependency_overrides[get_llm_client] = lambda: Paused(chunk_delay=0)
    path = f"/nodes/{a}/knowledge"
    denied = await call(client, "POST", path, 409, messageId=source["id"])
    assert "融合" in denied["detail"]
    assert await call(client, "GET", path) == []
