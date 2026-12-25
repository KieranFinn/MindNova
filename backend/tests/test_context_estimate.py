"""监督条：发出去之前就说得清这一问会带什么、占多少。只看不写，不碰模型，说的和真正发的对得上。"""

import json
import random

import pytest
from sqlalchemy import text

from app.config import settings
from app.main import app
from infra.db import get_db
from infra.repositories import NodeRepository
from services.context_estimate import ContextEstimator
from tests.http_helpers import ask, new_region
from tests.merge_helpers import call, everything, forbid, merge, two, watch
from tests.test_context_manager import SummaryLLM, branch, manager, root, say  # noqa: F401


def kinds(estimate) -> list[str]:
    return [part.kind for part in estimate.parts]


async def test_an_empty_node_carries_only_the_question(db, root):  # noqa: F811
    estimate = await ContextEstimator(manager(db)).estimate(root, "")
    assert (estimate.used, estimate.parts, estimate.missing) == (0, [], 0) and estimate.limit == 4000
    estimate = await ContextEstimator(manager(db)).estimate(root, "步长怎么选")
    assert kinds(estimate) == ["question"] and estimate.used == estimate.parts[0].tokens > 0


async def test_what_is_promised_is_what_is_sent(db, root):  # noqa: F811
    """随机的树、随机的预算：估算说带什么，真正发出去的就是什么。"""
    rng = random.Random(7)
    nodes, said = [await NodeRepository(db).get_by_id(root)], {root: []}
    for step in range(50):
        node = rng.choice(nodes)
        answers = [message for message in said[node.id] if message.role == "assistant"]
        if answers and rng.random() < 0.25 and len(nodes) < 9:
            child = await branch(db, node, node.id, rng.choice(answers), f"n{len(nodes)}")
            nodes.append(child)
            said[child.id] = []
            continue
        said[node.id].append(await say(db, node.id, "user", f"{step}问" + "字" * rng.randint(0, 40)))
        said[node.id].append(await say(db, node.id, "assistant", f"{step}答" + "字" * rng.randint(0, 300)))

    exact = 0
    for node in nodes:
        for budget in (150, 500, 6000):
            llm = SummaryLLM()
            context = manager(db, llm, max_messages=rng.choice([2, 6, 50]), max_tokens=budget)
            question = f"本轮问题 {node.id} {budget}"
            estimate = await ContextEstimator(context).estimate(node.id, question)
            assert llm.prompts == [], "只是看一眼，不能调模型"
            asked = await say(db, node.id, "user", question)
            built = await context.build(node.id, asked.id)
            trace = built.trace
            assert (trace.used, trace.limit) == (context.token_estimator.estimate_messages(built.messages), budget)
            assert trace.used <= budget and estimate.used <= budget
            parts = {kind: [part for part in estimate.parts if part.kind == kind] for kind in ("own", "source", "summary", "left_out")}
            assert sum(part.count for part in parts["own"]) == trace.own_messages
            assert sum(part.count for part in parts["source"]) == trace.inherited_messages
            if all(part.ready for part in parts["summary"]):
                exact += 1
                assert estimate.used == trace.used
                assert [part.title for part in parts["summary"]] == list(trace.summarized_nodes)
                assert [part.title for part in parts["left_out"]] == list(trace.shortened)
            else:
                assert len(llm.prompts) >= 1  # 说了要写摘要，就真的写了
            await db.execute(text("DELETE FROM messages WHERE id = :id"), {"id": asked.id})
            await db.commit()
    assert exact > 8


async def test_too_long_says_how_much_is_missing_instead_of_failing(db, root):  # noqa: F811
    context = manager(db, max_tokens=50)
    estimate = await ContextEstimator(context).estimate(root, "长" * 60)
    assert estimate.missing == estimate.used - 50 > 0 and kinds(estimate) == ["question"]


async def test_the_endpoint_only_looks(client):
    region = await new_region(client, "梯度下降")
    root_id = region["rootNodeId"]
    first = await ask(client, root_id, "步长怎么选")
    await ask(client, root_id, "分叉之后才聊的")
    child = await call(client, "POST", f"/nodes/{root_id}/children", title="学习率", forkMessageId=first["id"])
    await ask(client, child["id"], "怎么衰减")
    before = await everything()
    forbid("估算不许调模型")
    found = await call(client, "POST", f"/nodes/{child['id']}/context/estimate", question="再问一句")
    assert await everything() == before
    assert [(part["kind"], part["title"], part["count"]) for part in found["parts"]] == [("question", "", 1), ("own", "学习率", 2), ("source", "梯度下降", 2)]
    source = found["parts"][2]
    assert (source["nodeId"], source["through"], source["seq"]) == (root_id, first["id"], first["seq"])
    assert found["limit"] == settings.max_context_tokens and found["used"] == sum(part["tokens"] for part in found["parts"]) and found["missing"] == 0

    watch()
    answer = await ask(client, child["id"], "再问一句")
    assert (answer["context"]["used"], answer["context"]["limit"]) == (found["used"], found["limit"])
    await call(client, "POST", "/nodes/没有/context/estimate", 404, question="x")


async def test_merge_summaries_are_counted_and_never_dropped(client, monkeypatch):
    region, a, b = await two(client)
    made = await merge(client, region, a, b)
    found = await call(client, "POST", f"/nodes/{made['resultId']}/context/estimate", question="怎样区分")
    assert [part["kind"] for part in found["parts"]] == ["question", "opening"]
    monkeypatch.setattr(settings, "max_context_tokens", found["used"] - 1)
    short = await call(client, "POST", f"/nodes/{made['resultId']}/context/estimate", question="怎样区分")
    assert short["missing"] == 1 and [part["kind"] for part in short["parts"]] == ["question", "opening"]
    refused = await client.post(f"/api/v1/nodes/{made['resultId']}/messages?stream=v2", json={"content": "怎样区分"})
    assert refused.status_code == 422


async def test_every_way_of_reading_a_receipt_agrees(client):
    region = await new_region(client, "小票")
    path = f"/api/v1/nodes/{region['rootNodeId']}"
    body = {"content": "你好", "request_id": "r1"}

    async def streamed() -> dict:
        answer = (await client.post(f"{path}/messages?stream=v2", json=body)).text
        return json.loads(answer.split("event: done")[1].split("data: ")[1].splitlines()[0])["context"]

    first, again = await streamed(), await streamed()
    saved = (await client.get(f"{path}/messages")).json()[-1]["context"]
    asked = (await client.get(f"{path}/requests/r1")).json()[-1]["context"]
    assert first == again == saved == asked and first["used"] > 0


@pytest.mark.parametrize("old", ['{"own_messages": 2, "inherited_messages": 0, "summarized_nodes": [], "knowledge_ids": []}'])
async def test_old_receipts_stay_readable_and_do_not_pretend_to_be_zero(client, old):
    region = await new_region(client, "旧小票")
    await ask(client, region["rootNodeId"], "你好")
    async for session in app.dependency_overrides[get_db]():
        await session.execute(text("UPDATE messages SET context_trace = :old WHERE role = 'assistant'"), {"old": old})
        await session.commit()
    context = (await call(client, "GET", f"/nodes/{region['rootNodeId']}/messages"))[-1]["context"]
    assert (context["ownMessages"], context["used"], context["limit"], context["shortened"]) == (2, None, None, [])
