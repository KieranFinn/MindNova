"""本地测试故障回执与已发送原文。模型调用仅由内存替身记录。"""
from dataclasses import replace
from uuid import uuid4

import pytest

from app.deps import get_llm_client
from app.main import app
from domain.datetime_utils import utc_now
from domain.evidence import content_revision
from domain.message import Message
from domain.ports import LLMError
from domain.study import StudyChoice
from infra.repositories import MessageRepository
from services.context_receipt import read_receipt
from services.errors import ConflictError
from tests.conftest import create_region
from tests.http_helpers import ask, new_region
from tests.test_context_manager import root  # noqa: F401
from tests.test_context_native import exchange, local


@pytest.mark.parametrize(("code", "status"), [
    ("llm_auth_failed", "rejected"), ("llm_forbidden", "rejected"), ("llm_model_not_found", "rejected"),
    ("llm_timeout", "unknown"), ("llm_unreachable", "unknown"), ("llm_not_configured", "notSent"),
])
async def test_refusal_is_saved_once_then_retry_reuses_original_question(client, code, status):
    calls = []

    class RejectFirst:
        async def chat_stream(self, messages, json_output=False):
            calls.append(messages)
            if len(calls) == 1:
                raise LLMError(code, "测试错误")
            yield "恢复后的答复"

    app.dependency_overrides[get_llm_client] = RejectFirst
    node = (await new_region(client))["rootNodeId"]
    base = f"/api/v1/nodes/{node}/messages"
    body = {"content": "原问题", "requestId": "keep-id"}
    first = await client.post(base + "?stream=v2", json=body)
    assert first.text.count("event: error") == 1 and len(calls) == 1
    question, = (await client.get(base)).json()
    audit = question["context"]["audit"]
    assert audit["status"] == status
    assert "测试错误" not in str(audit)
    if status != "unknown":
        assert audit["errorCode"] == code
    assert audit["chatCalls"] == (0 if status == "notSent" else 1)
    for _ in range(2):
        assert "event: done" in (await client.post(base + "?stream=v2", json=body)).text
    stored, answer = (await client.get(base)).json()
    assert stored["id"] == question["id"] and answer["requestId"] == "keep-id" and len(calls) == 2
    assert not (stored.get("context") or {}).get("audit")


async def test_receipt_quotes_only_the_sent_turns_before_the_fork(client):
    calls = []
    class Echo:
        async def chat_stream(self, messages, json_output=False):
            calls.append(messages)
            yield "收到：" + messages[-1]["content"]

    app.dependency_overrides[get_llm_client] = Echo
    node = (await new_region(client))["rootNodeId"]
    first = await ask(client, node, "海面🌊高度为 7 米。")
    child = (await client.post(f"/api/v1/nodes/{node}/children",
                               json={"title": "观测", "forkMessageId": first["id"]})).json()["id"]
    await ask(client, node, "分叉以后的内容")
    answer = await ask(client, child, "接着计算高度")
    endpoint = f"/api/v1/nodes/{child}/messages/{answer['id']}/context"
    view = (await client.get(endpoint)).json()
    assert view["unavailable"] == 0 and "分叉以后" not in str(view)
    assert [entry["quote"] for entry in view["entries"]] == ["接着计算高度", "海面🌊高度为 7 米。", "收到：海面🌊高度为 7 米。"]
    for item in view["entries"]:
        assert item["quote"] in [m["content"] for m in calls[-1]]
        assert item["start"] == 0 and item["end"] == len(item["quote"])
    assert (await client.get(endpoint.replace(child, node))).status_code == 404
    assert (await client.get(endpoint.replace(answer["id"], first["id"]))).status_code == 404
    assert len(calls) == 3
    assert "海面🌊" not in str(answer["context"])


async def _save_receipt(db, ctx, node, question, **kwargs):
    repo = MessageRepository(db)
    request = str(uuid4())
    current = await repo.save(Message(str(uuid4()), node, "user", question, utc_now(), request_id=request))
    built = await ctx.build(node, current.id, **kwargs)
    built.trace.audit["status"] = "completed"
    reply = await repo.save(Message(str(uuid4()), node, "assistant", "收到", utc_now(), request_id=request, context=built.trace))
    return reply, "\n".join(m["content"] for m in built.messages)


async def test_receipt_restricts_ranges_and_hides_changed_sources(db, root):
    ctx = local(db, 370)
    source = await exchange(db, root, "原始条件", "🌊不得超过 7 米。" + "冗长背景。" * 700 + "最后确认 2.5 米。")
    await exchange(db, root, "继续", "先确认单位。")
    answer, sent = await _save_receipt(db, ctx, root, "继续计算")
    entries = (await read_receipt(ctx, root, answer.id))["entries"]
    spans = [e for e in entries if e.kind == "excerpt" and e.message_id == source.id]
    assert spans and all(e.quote in sent and e.quote == source.content[e.start:e.end] for e in spans)
    assert not any("冗长背景。" * 2 in e.quote for e in entries)
    await MessageRepository(db).update(replace(source, content="原件已被改动"))
    view = await read_receipt(ctx, root, answer.id)
    assert view["unavailable"] and "原件已被改动" not in str(view)
    assert not any(e.message_id == source.id for e in view["entries"])
    original, = await MessageRepository(db).get_by_request(root, answer.request_id, "user")
    await MessageRepository(db).update(replace(original, content="变化后的问题"))
    with pytest.raises(ConflictError):
        await read_receipt(ctx, root, answer.id)


async def test_receipt_does_not_show_unsent_code_or_later_material(db, root):
    ctx = local(db)
    await exchange(db, root, "制作原件", "~~~html\nUNSENT_CODE\n~~~\n这段文字可见")
    answer, sent = await _save_receipt(db, ctx, root, "继续")
    await exchange(db, root, "更晚的问题", "更晚的答案")
    entries = (await read_receipt(ctx, root, answer.id))["entries"]
    assert "UNSENT_CODE" not in sent and "UNSENT_CODE" not in str(entries)
    assert "这段文字可见" in str(entries) and "更晚" not in str(entries)
    assert all(e.quote in sent for e in entries)


async def test_receipt_study_requires_current_permission_for_same_receiver(db):
    region = await create_region(db)
    node, ctx = region.root_node_id, local(db)
    source = await exchange(db, node, "英语语法", "限定动词与时态")
    study = ctx.study
    await study.store.preferences(region.id, study.receiver, True)
    await study.store.record(region_id=region.id, node_id=node, message_id=source.id,
                             source_revision=content_revision(source.content), kind="practice.answered", subject_id="a",
                             version=1, operation_id="1", evidence={"questionId": "q2", "number": 2, "prompt": "合成练习",
                                                                  "choice": 0, "correct": 1, "options": ["work", "works"]})
    answer, sent = await _save_receipt(db, ctx, node, "第二题怎么做？", study=StudyChoice("a"))
    view = await read_receipt(ctx, node, answer.id)
    assert "合成练习" in sent and [e.quote for e in view["entries"] if e.kind == "study"] == ["合成练习"]
    assert "合成练习" not in str(await read_receipt(local(db, version=2), node, answer.id))
    await study.store.preferences(region.id, study.receiver, False)
    view = await read_receipt(ctx, node, answer.id)
    assert view["unavailable"] and "合成练习" not in str(view)
