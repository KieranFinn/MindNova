"""测试环境：先固定环境变量，再导入项目代码。

内存数据库、离线模型、独立的设置文件，保证测试碰不到本人的对话、密钥和付费模型。
"""

import os
import tempfile

os.environ["ENV_FILE"] = ""
for name in ("DEEPSEEK_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "DEFAULT_LLM_MODEL"):
    os.environ.pop(name, None)
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"
os.environ["LLM_PROVIDER"] = "fake"
os.environ["ALLOWED_HOSTS"] = '["test"]'
os.environ["MODEL_SETTINGS_PATH"] = os.path.join(tempfile.mkdtemp(prefix="dmq-test-"), "model.json")

import uuid

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker

from app.deps import get_llm_client, get_settings_store
from app.main import app
from domain.datetime_utils import utc_now
from domain.message import Message
from domain.model_settings import ModelSettings
from domain.node import Node
from domain.node_summary import NodeSummary
from domain.region import Region
from infra.db import Base, DBNode, DBRegion, get_db, init_db
from infra.event_bus import InMemoryEventBus
from infra.llm_client import FakeLLMClient
from infra.repositories import (
    GenerationRepository,
    HistoryRepository,
    KnowledgeRepository,
    LayoutRepository,
    MergeRepository,
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    RegionRepository,
    ReportRepository,
)
from infra.settings_store import FileModelSettingsStore
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.history_service import HistoryService
from services.node_service import NodeService
from services.region_service import RegionService


@pytest_asyncio.fixture(scope="function")
async def db() -> AsyncSession:
    """每个测试用例使用独立的内存数据库。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    AsyncSessionLocal = sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    async with AsyncSessionLocal() as session:
        yield session

    await engine.dispose()


@pytest.fixture
def event_bus() -> InMemoryEventBus:
    return InMemoryEventBus()


@pytest.fixture
def fake_llm_client() -> FakeLLMClient:
    return FakeLLMClient(response="这是自动生成的摘要。")


def history_for(db: AsyncSession) -> HistoryService:
    return HistoryService(
        HistoryRepository(db),
        RegionRepository(db),
        NodeRepository(db),
        MessageRepository(db),
        KnowledgeRepository(db),
        ReportRepository(db),
        LayoutRepository(db),
        SQLAlchemyUnitOfWork(db),
    )


@pytest_asyncio.fixture
async def message_repo(db: AsyncSession) -> MessageRepository:
    return MessageRepository(db)


@pytest_asyncio.fixture
async def summary_repo(db: AsyncSession) -> NodeSummaryRepository:
    return NodeSummaryRepository(db)


@pytest_asyncio.fixture
async def region_repo(db: AsyncSession) -> RegionRepository:
    return RegionRepository(db)


@pytest_asyncio.fixture
async def node_repo(db: AsyncSession) -> NodeRepository:
    return NodeRepository(db)


@pytest_asyncio.fixture
async def node_service(
    node_repo: NodeRepository,
    message_repo: MessageRepository,
    summary_repo: NodeSummaryRepository,
    region_repo: RegionRepository,
    db: AsyncSession,
) -> NodeService:
    return NodeService(
        node_repo=node_repo,
        message_repo=message_repo,
        summary_repo=summary_repo,
        region_repo=region_repo,
        layout_repo=LayoutRepository(db),
        knowledge_repo=KnowledgeRepository(db),
        report_repo=ReportRepository(db),
        generation_repo=GenerationRepository(db),
        merge_repo=MergeRepository(db),
        history=history_for(db),
        unit_of_work=SQLAlchemyUnitOfWork(db),
    )


@pytest_asyncio.fixture
async def region_service(
    region_repo: RegionRepository,
    node_repo: NodeRepository,
    message_repo: MessageRepository,
    summary_repo: NodeSummaryRepository,
    event_bus: InMemoryEventBus,
    db: AsyncSession,
) -> RegionService:
    return RegionService(
        region_repo=region_repo,
        node_repo=node_repo,
        message_repo=message_repo,
        summary_repo=summary_repo,
        event_bus=event_bus,
        layout_repo=LayoutRepository(db),
        knowledge_repo=KnowledgeRepository(db),
        report_repo=ReportRepository(db),
        generation_repo=GenerationRepository(db),
        history=history_for(db),
        history_repo=HistoryRepository(db),
        unit_of_work=SQLAlchemyUnitOfWork(db),
    )


async def create_region(db: AsyncSession, name: str = "测试") -> Region:
    region_id = str(uuid.uuid4())
    node_id = str(uuid.uuid4())
    region = Region(
        id=region_id,
        name=name,
        description=None,
        root_node_id=node_id,
        created_at=utc_now(),
    )
    node = Node.create_root(node_id=node_id, region_id=region_id, title=name)
    db.add(DBRegion(
        id=region.id,
        name=region.name,
        description=region.description,
        root_node_id=region.root_node_id,
        created_at=region.created_at,
    ))
    db.add(DBNode(
        id=node.id,
        region_id=node.region_id,
        parent_id=node.parent_id,
        title=node.title,
        depth=node.depth,
        created_at=node.created_at,
    ))
    await db.commit()
    return region


async def save_messages(
    message_repo: MessageRepository,
    node_id: str,
    count: int,
    start_index: int = 0,
) -> list[Message]:
    messages = []
    for i in range(count):
        role = "user" if (start_index + i) % 2 == 0 else "assistant"
        message = Message(
            id=str(uuid.uuid4()),
            node_id=node_id,
            role=role,
            content=f"message-{start_index + i}",
            created_at=utc_now(),
        )
        await message_repo.save(message)
        messages.append(message)
    return messages


async def save_summary(
    summary_repo: NodeSummaryRepository,
    node_id: str,
    content: str,
    message_count: int,
) -> NodeSummary:
    summary = NodeSummary(
        id=str(uuid.uuid4()),
        node_id=node_id,
        content=content,
        message_count=message_count,
        created_at=utc_now(),
    )
    await summary_repo.save(summary)
    return summary


@pytest_asyncio.fixture
async def client(tmp_path):
    """每个用例一份自己的数据库和设置，走完整的 HTTP 接口。"""
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'api.db'}")
    await init_db(engine)
    sessions = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def override_db():
        async with sessions() as session:
            yield session

    store = FileModelSettingsStore(
        tmp_path / "model.json", ModelSettings("fake", "deepseek-chat", "https://api.deepseek.com/v1")
    )
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(chunk_delay=0)
    app.dependency_overrides[get_settings_store] = lambda: store
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        yield http
    app.dependency_overrides.clear()
    await engine.dispose()
