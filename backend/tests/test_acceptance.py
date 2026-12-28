import asyncio
import json
import uuid

import pytest
from sqlalchemy.exc import SQLAlchemyError

from domain.datetime_utils import utc_now
from domain.message import Message
from domain.node_summary import NodeSummary
from infra.event_bus import InMemoryEventBus
from infra.llm_client import FakeLLMClient
from infra.repositories import (
    GenerationRepository,
    KnowledgeRepository,
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    RegionRepository,
    ReportRepository,
)
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.analysis_service import AnalysisService
from services.context_manager import ContextManager, ContextWindowConfig
from services.conversation_service import ConversationService
from services.errors import (
    AnalysisValidationError,
    ConflictError,
    ContextBudgetExceeded,
    InvalidReferenceError,
)
from services.node_service import NodeService
from services.node_summaries import MessageSummarizer
from infra.db import DBNode
from tests.bigbang_helpers import ReportModel, recorded_pair
from tests.conftest import history_for


class RecordingLLM:
    def __init__(self, response: str = "RECORDED_ANSWER"):
        self.response = response
        self.calls: list[list[dict[str, str]]] = []

    async def chat_stream(self, messages, json_output=False):
        if any("摘要助手" in message["content"] for message in messages):
            raise RuntimeError("Do not generate a summary in this test")
        self.calls.append(messages)
        yield self.response


def conversation(db, llm, max_messages=10, max_tokens=4000, message_repository=None):
    messages = message_repository or MessageRepository(db)
    nodes = NodeRepository(db)
    summaries = NodeSummaryRepository(db)
    unit_of_work = SQLAlchemyUnitOfWork(db)
    manager = ContextManager(
        messages,
        summaries,
        MessageSummarizer(llm),
        unit_of_work,
        config=ContextWindowConfig(max_messages, max_tokens),
        node_repo=nodes,
    )
    return ConversationService(
        messages, llm, InMemoryEventBus(), manager, nodes,
        GenerationRepository(db), history_for(db), unit_of_work,
    )


def analysis(db, message_repo, llm):
    nodes = NodeRepository(db)
    summaries = NodeSummaryRepository(db)
    unit_of_work = SQLAlchemyUnitOfWork(db)
    manager = ContextManager(
        message_repo,
        summaries,
        MessageSummarizer(llm),
        unit_of_work,
        node_repo=nodes,
    )
    return AnalysisService(
        nodes, message_repo, KnowledgeRepository(db), ReportRepository(db), llm,
        manager, history_for(db), unit_of_work,
    )


async def roundtrip(repo: MessageRepository, node_id: str, user: str, assistant: str):
    await repo.save(Message(str(uuid.uuid4()), node_id, "user", user, utc_now()))
    answer = await repo.save(Message(str(uuid.uuid4()), node_id, "assistant", assistant, utc_now()))
    await repo.db.commit()
    return answer


@pytest.mark.asyncio
async def test_answer_uses_only_its_immediately_preceding_message(region_service, message_repo, db, monkeypatch):
    first = (await region_service.create_region("本节点")).root_node_id
    other = (await region_service.create_region("隔离")).root_node_id
    reply = await roundtrip(message_repo, first, "相邻问题", "原回答")
    await roundtrip(message_repo, other, "不能带走", "无关回答")
    orphan = await message_repo.save(Message(str(uuid.uuid4()), first, "assistant", "无提问", utc_now()))
    await roundtrip(message_repo, first, "未来问题", "另一个回答")
    assert await message_repo.question_of(orphan) is None
    assert await message_repo.question_of(reply) == "相邻问题"
    model = ReportModel()

    def unexpected(*_):
        pytest.fail("追问建议和取卡不应读取整段历史")

    for method in ("get_by_node", "get_by_nodes", "completed_in"):
        monkeypatch.setattr(message_repo, method, unexpected)
    service = analysis(db, message_repo, model)
    await service.follow_ups(first, reply.id)
    assert len(model.seen) == 1 and "相邻问题" in model.seen[0]
    assert (await service.extract_knowledge(first, reply.id))[0].source_message_id == reply.id
    assert len(model.seen) == 2 and "相邻问题" in model.seen[1]
    assert not any(value in sent for sent in model.seen for value in ("不能带走", "未来问题", "无提问"))


@pytest.mark.asyncio
async def test_t1_empty_region_roundtrip_survives_reload(region_service, message_repo):
    region = await region_service.create_region("T1")
    llm = FakeLLMClient(response="持久化回答", chunk_delay=0)
    service = conversation(message_repo.db, llm)
    async for _ in service.send_message(region.root_node_id, "持久化问题"):
        pass
    message_repo.db.expire_all()
    messages = await service.get_messages(region.root_node_id)
    assert [(message.role, message.content, message.status) for message in messages] == [
        ("user", "持久化问题", "completed"),
        ("assistant", "持久化回答", "completed"),
    ]
    assert [message.seq for message in messages] == [1, 2]


@pytest.mark.asyncio
async def test_t2_two_level_anchor_isolation_summary_and_budget(
    region_service,
    node_service: NodeService,
    message_repo,
    summary_repo,
):
    region = await region_service.create_region("T2")
    root = region.root_node_id
    a1 = await roundtrip(message_repo, root, "A1_QUESTION", "A1_ANSWER")
    await roundtrip(message_repo, root, "A2_QUESTION", "A2_ANSWER")
    branch_b = await node_service.create_child_node(root, "B", a1.id)
    b1 = await roundtrip(message_repo, branch_b.id, "B1_QUESTION", "B1_ANSWER")
    branch_d = await node_service.create_child_node(root, "D", a1.id)
    await roundtrip(message_repo, branch_d.id, "D_QUESTION", "D_ANSWER")
    branch_c = await node_service.create_child_node(branch_b.id, "C", b1.id)
    other = await region_service.create_region("OTHER_REGION")
    await roundtrip(message_repo, other.root_node_id, "OTHER_QUESTION", "OTHER_ANSWER")

    llm = RecordingLLM()
    service = conversation(message_repo.db, llm)
    async for _ in service.send_message(branch_c.id, "C_QUESTION", "c-request"):
        pass
    context = llm.calls[-1]
    text = "\n".join(message["content"] for message in context)
    assert "A1_ANSWER" in text and "B1_ANSWER" in text
    assert "A2_ANSWER" not in text and "D_ANSWER" not in text and "OTHER_ANSWER" not in text
    assert text.count("C_QUESTION") == 1
    assert [message["content"] for message in context].index("A1_ANSWER") < [message["content"] for message in context].index("B1_ANSWER")

    await summary_repo.save(NodeSummary(
        id=str(uuid.uuid4()), node_id=root, content="LEAKED_A2_SUMMARY",
        message_count=4, through_seq=4, created_at=utc_now(),
    ))
    await summary_repo.db.commit()
    summary_llm = RecordingLLM()
    small_window = conversation(message_repo.db, summary_llm, max_messages=1)
    built = await small_window.context_manager.build_context(branch_c.id)
    summary_text = "\n".join(message["content"] for message in built)
    assert "LEAKED_A2_SUMMARY" not in summary_text
    assert "A2_ANSWER" not in summary_text
    assert summary_llm.calls == []

    budget_llm = RecordingLLM()
    budgeted = conversation(message_repo.db, budget_llm, max_tokens=35)
    current = next(message for message in await message_repo.get_by_request(branch_c.id, "c-request") if message.role == "user")
    context = await budgeted.context_manager.build_context(branch_c.id, current.id)
    assert budgeted.context_manager.token_estimator.estimate_messages(context) <= 35
    assert sum(message["content"] == current.content for message in context) == 1
    oversized = await message_repo.save(Message(
        str(uuid.uuid4()), branch_c.id, "user", "长" * 100, utc_now(), request_id="oversized-request",
    ))
    await message_repo.db.commit()
    with pytest.raises(ContextBudgetExceeded):
        await budgeted.context_manager.build_context(branch_c.id, oversized.id)


@pytest.mark.asyncio
async def test_t3_invalid_anchors_are_atomic_and_legacy_opens(
    region_service,
    node_service: NodeService,
    message_repo,
    node_repo,
    db,
):
    region = await region_service.create_region("T3")
    other_node = await node_service.create_child_node(region.root_node_id, "other")
    other_answer = await roundtrip(message_repo, other_node.id, "q", "a")
    user = Message(str(uuid.uuid4()), region.root_node_id, "user", "user", utc_now())
    user = await message_repo.save(user)
    generating = await message_repo.save(Message(
        str(uuid.uuid4()), region.root_node_id, "assistant", "partial", utc_now(), status="generating",
    ))
    await db.commit()
    before = len(await node_repo.get_by_region(region.id))
    for anchor in (other_answer.id, user.id, generating.id):
        with pytest.raises((InvalidReferenceError, ConflictError)):
            await node_service.create_child_node(region.root_node_id, "invalid", anchor)
    assert len(await node_repo.get_by_region(region.id)) == before

    legacy_id = str(uuid.uuid4())
    db.add(DBNode(
        id=legacy_id, region_id=region.id, parent_id=region.root_node_id,
        fork_message_id=None, legacy_unanchored=True, title="legacy", depth=1, created_at=utc_now(),
    ))
    await db.commit()
    legacy = await node_service.get_node(legacy_id)
    assert legacy and legacy.legacy_unanchored
    llm = RecordingLLM()
    service = conversation(db, llm)
    visible = await service.context_manager.visible_messages(legacy_id)
    assert visible == []


@pytest.mark.asyncio
async def test_t4_delayed_streams_stay_in_their_nodes(region_service, node_service, message_repo):
    region = await region_service.create_region("T4")
    node_b = await node_service.create_child_node(region.root_node_id, "B")

    class DelayedLLM:
        async def chat_stream(self, messages, json_output=False):
            yield f"FOR:{messages[-1]['content']}"
            await asyncio.sleep(0.02)
            yield ":END"

    service = conversation(message_repo.db, DelayedLLM())
    stream = service.stream_message(region.root_node_id, "A", "request-a")
    first = await anext(stream)
    assert first.text == "FOR:A"
    async for _ in service.send_message(node_b.id, "B", "request-b"):
        pass
    remaining = [event async for event in stream]
    assert remaining[-1].kind == "done"
    a_messages = await message_repo.get_by_node(region.root_node_id)
    b_messages = await message_repo.get_by_node(node_b.id)
    assert "FOR:A:END" in a_messages[-1].content
    assert "FOR:B:END" in b_messages[-1].content
    assert "FOR:A" not in b_messages[-1].content


@pytest.mark.asyncio
async def test_t4_interruption_persistence_failure_and_deduplication(region_service, message_repo):
    region = await region_service.create_region("T4 failures")

    class InterruptedLLM:
        async def chat_stream(self, messages, json_output=False):
            yield "半截中文"
            raise RuntimeError("interrupted")

    service = conversation(message_repo.db, InterruptedLLM())
    events = []
    with pytest.raises(RuntimeError, match="interrupted"):
        async for event in service.stream_message(region.root_node_id, "中断", "interrupted-request"):
            events.append(event)
    assert all(event.kind != "done" for event in events)
    interrupted = (await message_repo.get_by_node(region.root_node_id))[-1]
    assert interrupted.status == "interrupted" and interrupted.content == "半截中文"

    class FailingSaveRepository(MessageRepository):
        async def update(self, message):
            if message.status == "completed":
                raise SQLAlchemyError("injected final save failure")
            await super().update(message)

    failing_repo = FailingSaveRepository(message_repo.db)
    failing = conversation(
        message_repo.db,
        FakeLLMClient(response="最后一片", chunk_delay=0),
        message_repository=failing_repo,
    )
    events = []
    with pytest.raises(SQLAlchemyError):
        async for event in failing.stream_message(region.root_node_id, "落库失败", "save-failure"):
            events.append(event)
    assert all(event.kind != "done" for event in events)
    failed = (await message_repo.get_by_node(region.root_node_id))[-1]
    assert failed.status == "interrupted"

    dedup = conversation(message_repo.db, FakeLLMClient(response="一次", chunk_delay=0))
    async for _ in dedup.send_message(region.root_node_id, "去重", "same-request"):
        pass
    before = len(await message_repo.get_by_node(region.root_node_id))
    replay = [event async for event in dedup.stream_message(region.root_node_id, "去重", "same-request")]
    assert len(replay) == 1 and replay[0].kind == "done"
    assert len(await message_repo.get_by_node(region.root_node_id)) == before


@pytest.mark.asyncio
async def test_t7_analysis_dedup_report_recovery_and_isolation(region_service, message_repo, db):
    region = await region_service.create_region("T7")
    source = await roundtrip(message_repo, region.root_node_id, "分析问题", "分析回答")
    llm = FakeLLMClient(chunk_delay=0)
    service = analysis(db, message_repo, llm)
    questions = await service.follow_ups(region.root_node_id, source.id)
    assert len(questions) == 3
    first = await service.extract_knowledge(region.root_node_id, source.id)
    second = await service.extract_knowledge(region.root_node_id, source.id)
    assert len(first) == len(second) == 1
    ids = await recorded_pair(message_repo, region.id, region.root_node_id)
    service = analysis(db, message_repo, ReportModel())
    offer = (await service.bigbang.inspect(region.id))["opportunity"]
    report = await service.generate_bigbang(region.id, token=offer["token"])
    assert report.content["insight"]["source_ids"] == ids

    other = await region_service.create_region("OTHER")
    assert await service.list_knowledge(other.root_node_id) == []

    await recorded_pair(message_repo, region.id, region.root_node_id, second=True)
    current = (await service.bigbang.inspect(region.id))["opportunity"]["token"]
    assert current != offer["token"]

    class InvalidCitationLLM(ReportModel):
        def _answer(self, system, prompt):
            result = json.loads(super()._answer(system, prompt))
            result["insight"]["source_ids"] = ["invented"]
            return json.dumps(result)

    invalid = analysis(db, message_repo, InvalidCitationLLM())
    with pytest.raises(AnalysisValidationError, match="缺少对照两侧可核对的来源"):
        await invalid.generate_bigbang(region.id, token=current)
    latest = await service.latest_bigbang(region.id)
    assert latest and latest.id == report.id

    class InterruptedAnalysisLLM:
        async def chat_stream(self, messages, json_output=False):
            yield '{"overview":"partial'
            raise RuntimeError("analysis stream interrupted")

    interrupted = analysis(db, message_repo, InterruptedAnalysisLLM())
    with pytest.raises(RuntimeError, match="analysis stream interrupted"):
        await interrupted.generate_bigbang(region.id, token=current)
    latest = await service.latest_bigbang(region.id)
    assert latest and latest.id == report.id
    async for _ in conversation(db, FakeLLMClient(response="聊天仍可用", chunk_delay=0)).send_message(region.root_node_id, "继续"):
        pass
    assert (await message_repo.get_by_node(region.root_node_id))[-1].status == "completed"
