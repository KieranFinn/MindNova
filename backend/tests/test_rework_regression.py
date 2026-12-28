import ast
import sqlite3
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from domain.analysis import KnowledgeCard
from domain.datetime_utils import utc_now
from domain.message import ContextTrace, Message
from domain.node import Node
from domain.region import Region
from infra.db import init_db
from infra.llm_client import FakeLLMClient
from infra.migration import MigrationConflictError, MigrationError, checksum, migrate_v1
from infra.repositories import (
    KnowledgeRepository,
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    RegionRepository,
    ReportRepository,
)
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.analysis_service import AnalysisService
from services.context_manager import BuiltContext, ContextManager
from services.conversation_service import ConversationService
from services.node_summaries import MessageSummarizer
from tests.conftest import history_for


V1_SCHEMA = Path(__file__).parents[1] / "scripts" / "v1_schema.sql"
V1_TABLES = ("regions", "nodes", "edges", "messages", "knowledge_points", "llm_cache")


def create_real_v1(path: Path) -> None:
    with sqlite3.connect(path) as db:
        db.executescript(V1_SCHEMA.read_text(encoding="utf-8"))
        db.execute(
            "INSERT INTO regions VALUES (?, ?, ?, ?, ?, ?, ?)",
            ("r", "旧区", "desc", "blue", "one,two", "2024-01-01 00:00:00", "2024-01-01 00:08:00"),
        )
        db.executemany(
            "INSERT INTO nodes VALUES (?, ?, ?, ?, ?, ?)",
            [
                ("root", "r", None, "根", "2024-01-01 00:00:00", "2024-01-01 00:03:00"),
                ("child", "r", "root", "子", "2024-01-01 00:01:00", "2024-01-01 00:04:00"),
            ],
        )
        db.execute("INSERT INTO edges VALUES ('edge', 'root', 'child', 'r')")
        db.executemany(
            "INSERT INTO messages VALUES (?, ?, ?, ?, ?)",
            [
                ("m1", "root", "user", "独立旧问题", "2024-01-01 00:02:00"),
                ("m2", "root", "assistant", "独立旧回答", "2024-01-01 00:03:00"),
            ],
        )
        db.execute(
            "INSERT INTO knowledge_points VALUES (?, ?, ?, ?, ?, ?, ?)",
            ("kp", "r", "原始知识", "原始摘要", "root", "2024-01-01 00:05:00", "2024-01-01 00:06:00"),
        )
        db.execute(
            "INSERT INTO llm_cache VALUES (?, ?, ?, ?, ?, ?, ?)",
            ("cache", "root", "old-model", "hash", "缓存原文", "2024-01-01 00:06:00", "2024-01-01 00:07:00"),
        )


def test_real_v1_ddl_migrates_without_reverse_engineered_columns(tmp_path):
    source = tmp_path / "real-v1.db"
    target = tmp_path / "hybrid.db"
    create_real_v1(source)
    with sqlite3.connect(source) as db:
        region_columns = {row[1] for row in db.execute("PRAGMA table_info(regions)")}
        node_columns = {row[1] for row in db.execute("PRAGMA table_info(nodes)")}
        assert region_columns == {"id", "name", "description", "color", "tags", "created_at", "last_active_at"}
        assert node_columns == {"id", "region_id", "parent_id", "title", "created_at", "last_active_at"}
        assert "root_node_id" not in region_columns
        assert "depth" not in node_columns

    before = checksum(source)
    result = migrate_v1(source, target)

    assert result["source_sha256_after"] == before
    assert result["content_consistent"] and result["relations_valid"]
    assert result["source_counts"] == result["target_counts"]
    with sqlite3.connect(target) as db:
        assert db.execute("SELECT root_node_id, color, tags FROM regions WHERE id='r'").fetchone() == (
            "root", "blue", "one,two"
        )
        assert db.execute("SELECT depth, legacy_unanchored FROM nodes WHERE id='child'").fetchone() == (1, 1)
        assert db.execute("SELECT source, target FROM edges WHERE id='edge'").fetchone() == ("root", "child")
        assert db.execute("SELECT content, summary FROM knowledge_points WHERE id='kp'").fetchone() == (
            "原始知识", "原始摘要"
        )
        assert db.execute("SELECT response FROM llm_cache WHERE id='cache'").fetchone()[0] == "缓存原文"


def test_content_conflict_rolls_back_new_rows_and_emits_field_report(tmp_path):
    source = tmp_path / "real-v1.db"
    target = tmp_path / "hybrid.db"
    create_real_v1(source)
    migrate_v1(source, target)
    with sqlite3.connect(source) as db:
        db.execute(
            "INSERT INTO messages VALUES ('m3', 'child', 'user', '冲突时不应部分导入', '2024-01-01 00:04:00')"
        )
    with sqlite3.connect(target) as db:
        db.execute("UPDATE messages SET content='目标端不同内容' WHERE id='m2'")
    before = checksum(source)

    with pytest.raises(MigrationConflictError) as caught:
        migrate_v1(source, target)

    assert caught.value.report["status"] == "conflict"
    assert {
        (item["table"], item["id"], item["field"], item["source_value"], item["target_value"])
        for item in caught.value.conflicts
    } >= {("messages", "m2", "content", "独立旧回答", "目标端不同内容")}
    assert checksum(source) == before
    with sqlite3.connect(target) as db:
        assert db.execute("SELECT content FROM messages WHERE id='m2'").fetchone()[0] == "目标端不同内容"
        assert db.execute("SELECT COUNT(*) FROM messages WHERE id='m3'").fetchone()[0] == 0


def test_invalid_v1_edge_relation_is_rejected_before_target_creation(tmp_path):
    source = tmp_path / "invalid-edge.db"
    target = tmp_path / "hybrid.db"
    create_real_v1(source)
    with sqlite3.connect(source) as db:
        db.execute("INSERT INTO edges VALUES ('orphan-edge', 'root', 'missing', 'r')")

    with pytest.raises(MigrationError, match="orphan"):
        migrate_v1(source, target)
    assert not target.exists()


@dataclass
class AnalysisHarness:
    service: AnalysisService
    regions: RegionRepository
    nodes: NodeRepository
    messages: MessageRepository
    knowledge: KnowledgeRepository
    unit_of_work: SQLAlchemyUnitOfWork


@asynccontextmanager
async def analysis_harness(path: Path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    await init_db(engine)
    session = AsyncSession(engine, expire_on_commit=False)
    regions = RegionRepository(session)
    nodes = NodeRepository(session)
    messages = MessageRepository(session)
    summaries = NodeSummaryRepository(session)
    knowledge = KnowledgeRepository(session)
    reports = ReportRepository(session)
    llm = FakeLLMClient(chunk_delay=0)
    unit_of_work = SQLAlchemyUnitOfWork(session)
    context = ContextManager(
        messages,
        summaries,
        MessageSummarizer(llm),
        unit_of_work,
        node_repo=nodes,
    )
    service = AnalysisService(
        nodes, messages, knowledge, reports, llm, context, history_for(session), unit_of_work
    )
    try:
        yield AnalysisHarness(service, regions, nodes, messages, knowledge, unit_of_work)
    finally:
        await session.close()
        await engine.dispose()


async def save_message(harness: AnalysisHarness, message_id: str, node_id: str, role: str, content: str):
    return await harness.messages.save(
        Message(message_id, node_id, role, content, datetime(2024, 1, 1) + timedelta(minutes=len(message_id)))
    )


async def add_card(
    harness: AnalysisHarness,
    card_id: str,
    region_id: str,
    node_id: str,
    source_message_id: str,
    content: str,
    minute: int,
):
    await harness.knowledge.save(
        KnowledgeCard(
            card_id,
            region_id,
            node_id,
            source_message_id,
            content,
            " ".join(content.casefold().split()),
            datetime(2024, 1, 1) + timedelta(minutes=minute),
        )
    )


async def seed_branch_knowledge(harness: AnalysisHarness) -> dict[str, str]:
    for region_id, root_id in (("r", "root"), ("other-region", "other-root")):
        await harness.regions.save(
            Region(region_id, region_id, None, root_id, datetime(2024, 1, 1))
        )
        await harness.nodes.save(Node.create_root(root_id, region_id, region_id))
    root_a1 = await save_message(harness, "a1", "root", "assistant", "第一回答")
    await save_message(harness, "a2", "root", "assistant", "锚点后的回答")
    branch_b = Node("b", "r", "root", "B", 1, datetime(2024, 1, 1), fork_message_id=root_a1.id)
    branch_d = Node("d", "r", "root", "D", 1, datetime(2024, 1, 1), fork_message_id=root_a1.id)
    await harness.nodes.save(branch_b)
    await harness.nodes.save(branch_d)
    await save_message(harness, "b1", "b", "assistant", "B 回答")
    await save_message(harness, "d1", "d", "assistant", "D 回答")
    await save_message(harness, "other-answer", "other-root", "assistant", "其他区域回答")

    await add_card(harness, "best", "r", "root", "a1", "Python 列表推导式", 1)
    await add_card(harness, "partial", "r", "root", "a1", "Python 列表的基础知识", 2)
    await add_card(harness, "after-anchor", "r", "root", "a2", "Python 列表推导式（锚点后）", 3)
    await add_card(harness, "branch-b", "r", "b", "b1", "Python 列表推导式", 4)
    await add_card(harness, "branch-d", "r", "d", "d1", "Python 列表推导式（兄弟）", 5)
    await add_card(
        harness, "other", "other-region", "other-root", "other-answer", "Python 列表推导式（其他区域）", 6
    )
    await harness.unit_of_work.commit()
    return {
        "region": "r", "root": "root", "b": "b", "d": "d", "other_region": "other-region",
        "other_root": "other-root", "a1": "a1", "a2": "a2", "b1": "b1", "d1": "d1",
    }


@pytest.mark.asyncio
async def test_keyword_search_ranks_matches_after_anchor_visibility_filter(tmp_path):
    async with analysis_harness(tmp_path / "keyword.db") as harness:
        ids = await seed_branch_knowledge(harness)
        matches = await harness.service.search_knowledge(ids["b"], "Python 列表推导式")

        assert [match.card.id for match in matches] == ["best", "branch-b", "partial"]
        assert matches[0].score == matches[1].score > matches[2].score > 0
        assert matches[0].matched_keywords
        assert {match.card.source_message_id for match in matches}.isdisjoint(
            {ids["a2"], ids["d1"], "other-answer"}
        )


@pytest.mark.asyncio
async def test_keyword_search_isolates_siblings_and_regions_in_both_directions(tmp_path):
    async with analysis_harness(tmp_path / "isolation.db") as harness:
        ids = await seed_branch_knowledge(harness)
        b_matches = await harness.service.search_knowledge(ids["b"], "Python")
        d_matches = await harness.service.search_knowledge(ids["d"], "Python")
        root_matches = await harness.service.search_knowledge(ids["root"], "Python")
        other_matches = await harness.service.search_knowledge(ids["other_root"], "Python")

        assert {match.card.id for match in b_matches} == {"best", "partial", "branch-b"}
        assert {match.card.id for match in d_matches} == {"best", "partial", "branch-d"}
        assert {match.card.id for match in root_matches} == {"best", "partial", "after-anchor"}
        assert {match.card.id for match in other_matches} == {"other"}


class MemoryUnitOfWork:
    def __init__(self):
        self.commits = 0
        self.rollbacks = 0

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        self.rollbacks += 1


class MemoryMessages:
    def __init__(self):
        self.rows = {}

    async def get_by_request(self, node_id, request_id, role=None):
        return [
            row for row in self.rows.values()
            if row.node_id == node_id and row.request_id == request_id and (role is None or row.role == role)
        ]

    async def save(self, message):
        seq = message.seq or 1 + sum(row.node_id == message.node_id for row in self.rows.values())
        row = replace(message, seq=seq)
        self.rows[row.id] = row
        return row

    async def update(self, message):
        self.rows[message.id] = message

    async def get_by_id(self, message_id):
        return self.rows.get(message_id)

    async def get_by_node(self, node_id):
        return sorted((row for row in self.rows.values() if row.node_id == node_id), key=lambda row: row.seq)

    async def delete(self, message_id):
        self.rows.pop(message_id, None)


class MemoryNodes:
    def __init__(self, node):
        self.node = node

    async def get_by_id(self, node_id, *, for_update=False):
        return self.node if node_id == self.node.id else None


class MemoryGenerations:
    def __init__(self):
        self.active = {}

    async def get(self, node_id):
        return self.active.get(node_id)

    async def acquire(self, node_id, request_id, created_at):
        self.active[node_id] = request_id

    async def release(self, node_id):
        self.active.pop(node_id, None)


class MemoryEvents:
    async def publish(self, event):
        pass


class ContextStub:
    study = None

    async def build(self, node_id, current_message_id=None):
        return BuiltContext([{"role": "user", "content": "纯内存上下文"}], ContextTrace(own_messages=1))


class StreamStub:
    async def chat_stream(self, messages, json_output=False):
        assert messages == [{"role": "user", "content": "纯内存上下文"}]
        yield "无数据库回答"


@pytest.mark.asyncio
async def test_conversation_executes_with_in_memory_domain_ports():
    root = Node.create_root("root", "r", "root")
    messages = MemoryMessages()
    unit_of_work = MemoryUnitOfWork()
    history = AsyncMock()
    service = ConversationService(
        messages,
        StreamStub(),
        MemoryEvents(),
        ContextStub(),
        MemoryNodes(root),
        MemoryGenerations(),
        history,
        unit_of_work,
    )

    events = [event async for event in service.stream_message("root", "离线问题", "memory-request")]

    assert events[-1].kind == "done"
    stored = await messages.get_by_node("root")
    assert [(row.role, row.status) for row in stored] == [("user", "completed"), ("assistant", "completed")]
    assert stored[-1].content == "无数据库回答"
    history.record.assert_awaited_once()
    assert stored[-1].context == ContextTrace(own_messages=1)
    assert unit_of_work.commits == 2


def test_service_layer_does_not_import_infrastructure():
    services = Path(__file__).parents[1] / "services"
    for path in services.glob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                names = {alias.name for alias in node.names}
                assert not any(name == "sqlalchemy" or name.startswith(("sqlalchemy.", "infra.")) for name in names), path
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert not node.module.startswith(("sqlalchemy", "infra")), path
