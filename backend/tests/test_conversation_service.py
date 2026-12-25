import uuid

import pytest

from domain.events import MessageAppended
from domain.message import Message
from infra.event_bus import InMemoryEventBus
from infra.llm_client import FakeLLMClient
from infra.repositories import GenerationRepository, MessageRepository, NodeRepository, NodeSummaryRepository
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.context_manager import ContextManager, ContextWindowConfig
from services.conversation_service import ConversationService
from services.node_summaries import MessageSummarizer
from services.region_service import RegionService
from tests.conftest import history_for


def make_service(message_repo, summary_repo, event_bus, llm_client, context_manager=None):
    nodes = NodeRepository(message_repo.db)
    unit_of_work = SQLAlchemyUnitOfWork(message_repo.db)
    manager = context_manager or ContextManager(
        message_repo,
        summary_repo,
        MessageSummarizer(llm_client),
        unit_of_work,
        node_repo=nodes,
    )
    return ConversationService(
        message_repo=message_repo,
        llm_client=llm_client,
        event_bus=event_bus,
        context_manager=manager,
        node_repo=nodes,
        generation_repo=GenerationRepository(message_repo.db),
        history=history_for(message_repo.db),
        unit_of_work=unit_of_work,
    )


@pytest.fixture
def conversation_service(
    message_repo: MessageRepository,
    summary_repo: NodeSummaryRepository,
    event_bus: InMemoryEventBus,
) -> ConversationService:
    return make_service(
        message_repo, summary_repo, event_bus, FakeLLMClient(response="模拟回复")
    )


@pytest.mark.asyncio
async def test_send_message_saves_user_and_assistant(
    conversation_service: ConversationService,
    region_service: RegionService,
    message_repo: MessageRepository,
):
    """发送消息后，应保存用户消息和完整的 AI 回复。"""
    region = await region_service.create_region("测试")
    node_id = region.root_node_id

    chunks = []
    async for chunk in conversation_service.send_message(node_id, "你好"):
        chunks.append(chunk)

    assert "".join(chunks) == "模拟回复"

    messages = await message_repo.get_by_node(node_id)
    assert len(messages) == 2
    assert messages[0].role == "user"
    assert messages[0].content == "你好"
    assert messages[1].role == "assistant"
    assert messages[1].content == "模拟回复"


@pytest.mark.asyncio
async def test_send_message_publishes_event(
    conversation_service: ConversationService,
    region_service: RegionService,
    event_bus: InMemoryEventBus,
):
    """发送消息保存 assistant 消息后应发布 MessageAppended 事件。"""
    events = []

    async def capture(event):
        events.append(event)

    event_bus.subscribe("MessageAppended", capture)

    region = await region_service.create_region("测试")
    node_id = region.root_node_id

    async for _ in conversation_service.send_message(node_id, "你好"):
        pass

    assert len(events) == 1
    assert isinstance(events[0], MessageAppended)
    assert events[0].node_id == node_id


@pytest.mark.asyncio
async def test_send_message_user_saved_even_if_llm_fails(
    message_repo: MessageRepository,
    summary_repo: NodeSummaryRepository,
    event_bus: InMemoryEventBus,
    region_service: RegionService,
):
    """LLM 调用失败时，用户消息仍应被保存，且 assistant 消息不保存。"""

    class FailingLLMClient:
        async def chat_stream(self, messages, json_output=False):
            raise RuntimeError("LLM 不可用")
            yield ""

    service = make_service(message_repo, summary_repo, event_bus, FailingLLMClient())

    region = await region_service.create_region("测试")
    node_id = region.root_node_id

    with pytest.raises(RuntimeError, match="LLM 不可用"):
        async for _ in service.send_message(node_id, "你好"):
            pass

    messages = await message_repo.get_by_node(node_id)
    assert len(messages) == 1
    assert messages[0].role == "user"
    assert messages[0].content == "你好"


@pytest.mark.asyncio
async def test_get_messages(
    conversation_service: ConversationService,
    region_service: RegionService,
):
    """get_messages 应返回节点下所有消息。"""
    region = await region_service.create_region("测试")
    node_id = region.root_node_id

    async for _ in conversation_service.send_message(node_id, "你好"):
        pass

    messages = await conversation_service.get_messages(node_id)
    assert len(messages) == 2
    assert messages[0].role == "user"
    assert messages[1].role == "assistant"


@pytest.mark.asyncio
async def test_send_message_uses_context_compression(
    message_repo: MessageRepository,
    summary_repo: NodeSummaryRepository,
    event_bus: InMemoryEventBus,
    region_service: RegionService,
):
    """消息数超过窗口时，ConversationService 应触发上下文摘要。"""

    class SummarizingLLMClient:
        async def chat_stream(self, messages, json_output=False):
            # 第一条调用是摘要，第二条是对话
            yield "摘要内容"

    service = make_service(
        message_repo,
        summary_repo,
        event_bus,
        SummarizingLLMClient(),
        context_manager=ContextManager(
            message_repo=message_repo,
            summary_repo=summary_repo,
            summarizer=MessageSummarizer(SummarizingLLMClient()),
            unit_of_work=SQLAlchemyUnitOfWork(message_repo.db),
            node_repo=NodeRepository(message_repo.db),
            config=ContextWindowConfig(max_context_messages=2),
        ),
    )

    region = await region_service.create_region("测试")
    node_id = region.root_node_id

    # 发送 4 条消息，超过窗口大小 2
    for i in range(4):
        async for _ in service.send_message(node_id, f"消息{i}"):
            pass

    # 应生成摘要
    summary = await summary_repo.get_latest_by_node(node_id)
    assert summary is not None
    assert summary.content == "摘要内容"
    assert summary.message_count >= 2


async def test_hanging_up_right_after_the_answer_does_not_undo_it(
    message_repo, summary_repo, event_bus, region_service
):
    """回答已经完整存好，用户恰好在这一刻关掉页面，不能把它改回“未完成”。"""
    region = await region_service.create_region("收尾")
    service = make_service(message_repo, summary_repo, event_bus, FakeLLMClient("完整的回答", chunk_delay=0))
    stream = service.stream_message(region.root_node_id, "问题", "done-then-close")
    async for event in stream:
        if event.kind == "done":
            break
    await stream.aclose()
    answer = (await message_repo.get_by_node(region.root_node_id))[-1]
    assert (answer.status, answer.content) == ("completed", "完整的回答")
    assert await service.generation_repo.get(region.root_node_id) is None
