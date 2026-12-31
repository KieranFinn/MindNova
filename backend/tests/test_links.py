"""线：决定模型看得到谁的对话，也决定图上连着谁。一个节点可以有好几条。"""

import sqlite3
from datetime import datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from domain.link import Link, visible_sources
from domain.message import Message
from domain.node import Node
from infra.db import init_db
from infra.llm_client import FakeLLMClient
from infra.repositories import MessageRepository, NodeRepository, NodeSummaryRepository
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.context_manager import ContextManager, ContextWindowConfig
from services.node_summaries import MessageSummarizer
from tests.http_helpers import ask, new_region

START = datetime(2026, 1, 1)


def node(name: str, parent: str | None = None, fork: str | None = None, sources: tuple[Link, ...] = (), **more) -> Node:
    return Node(name, "r", parent, name, 1 if parent else 0, START, fork_message_id=fork, sources=sources, **more)


def seen(nodes: list[Node], target: str) -> list[tuple[str, frozenset[str] | None]]:
    return [(item.id, anchors) for item, anchors in visible_sources({item.id: item for item in nodes}, target)]


def test_a_node_under_a_parent_always_has_a_line_from_it():
    assert node("甲", "根", "根1").sources == (Link("根", "甲", "branch", "根1"),)
    assert node("甲", "根").sources == (Link("根", "甲", "branch", None),)
    assert node("旧", "根", legacy_unanchored=True).sources[0].through is None
    assert node("根").suggest_child("猜", "猜", "猜得对吗？").sources == (Link("根", "猜", "lift", None),)
    assert node("根").sources == ()
    with pytest.raises(ValueError):
        Link("甲", "甲", "related")


def test_only_lines_that_carry_a_conversation_make_it_visible():
    tree = [node("上"), node("根", "上", sources=(Link("上", "根", "lift"),)), node("甲", "根", "根1"), node("乙", "根", "根2")]
    assert seen(tree, "甲") == [("根", {"根1"}), ("甲", None)]
    linked = node("乙", "根", "根2", sources=(Link("根", "乙", "branch", "根2"), Link("甲", "乙", "related")))
    assert seen([*tree[:3], linked], "乙") == [("根", {"根2"}), ("乙", None)]


def test_two_conversations_meet_and_the_shared_past_appears_once():
    both = (Link("甲", "合", "merge", "甲1"), Link("乙", "合", "merge", "乙1"))
    tree = [node("根"), node("甲", "根", "根1"), node("乙", "根", "根2"), node("合", "甲", sources=both)]
    assert seen(tree, "合") == [("根", {"根1", "根2"}), ("甲", {"甲1"}), ("乙", {"乙1"}), ("合", None)]


def test_broken_lines_are_reported_instead_of_guessed():
    loop = [node("甲", sources=(Link("乙", "甲", "merge", "x"),)), node("乙", sources=(Link("甲", "乙", "merge", "y"),))]
    with pytest.raises(ValueError, match="cycle"):
        seen(loop, "甲")
    with pytest.raises(ValueError, match="incomplete"):
        seen([node("甲", "没了", "没了1")], "甲")


def test_deep_sources_do_not_use_recursion():
    chain = [node("0")] + [node(str(i), str(i - 1), f"答{i}") for i in range(1, 5500)]
    visible = seen(chain, "5499")
    assert [key for key, _ in visible] == [n.id for n in chain]
    assert visible[0][1] == {"答1"} and visible[-1][1] is None


async def test_the_model_reads_both_sources_up_to_the_chosen_answers(db):
    nodes, messages = NodeRepository(db), MessageRepository(db)

    async def talk(name: str, rounds: int) -> None:
        for index in range(1, rounds + 1):
            at = START + timedelta(minutes=index)
            await messages.save(Message(f"{name}问{index}", name, "user", f"{name}问{index}", at))
            await messages.save(Message(f"{name}答{index}", name, "assistant", f"{name}答{index}", at))

    await nodes.save(node("根"))
    await talk("根", 2)
    await nodes.save(node("甲", "根", "根答1"))
    await talk("甲", 2)
    await nodes.save(node("乙", "根", "根答2"))
    await talk("乙", 2)
    await nodes.save(node("旁", "根", "根答1"))
    await talk("旁", 1)
    await nodes.save(node("合", "甲", sources=(
        Link("甲", "合", "merge", "甲答1"), Link("乙", "合", "merge", "乙答2"), Link("旁", "合", "related"),
    )))
    await db.commit()
    context = ContextManager(
        messages, NodeSummaryRepository(db), MessageSummarizer(FakeLLMClient(chunk_delay=0)), SQLAlchemyUnitOfWork(db),
        nodes, config=ContextWindowConfig(20, 8000),
    )

    built = await context.build("合")

    # 共同的过去只出现一次，取两边看得最远的；甲只到选中的那句；只是有关的一个字都不带
    assert [item["content"] for item in built.messages] == [
        "根问1", "根答1", "根问2", "根答2", "甲问1", "甲答1", "乙问1", "乙答1", "乙问2", "乙答2",
    ]
    assert built.trace.inherited_messages == 10
    # 原来的两个不受影响
    assert [item["content"] for item in (await context.build("甲")).messages][:2] == ["根问1", "根答1"]
    assert "乙问1" not in str((await context.build("甲")).messages)
    stored = {item.id: item for item in await nodes.get_by_region("r")}
    assert [link.kind for link in stored["合"].sources] == ["merge", "merge", "related"]
    assert (await nodes.get_by_id("合")).sources == stored["合"].sources


async def test_lines_are_listed_with_the_nodes_and_leave_with_them(client):
    region = await new_region(client, "梯度下降")
    url, root = f"/api/v1/regions/{region['id']}", region["rootNodeId"]
    answer = await ask(client, root, "步长怎么选")
    draft = (await client.post(f"{url}/abstract")).json()
    parent = (await client.post(f"{url}/abstract/apply", json={"draftId": draft["draftId"]})).json()
    child = (await client.post(f"/api/v1/nodes/{root}/children", json={"title": "学习率"})).json()
    assert child["sources"] == [{"sourceId": root, "kind": "branch", "through": answer["id"]}]
    lines = {item["title"]: [(line["sourceId"], line["kind"], line["through"]) for line in item["sources"]]
             for item in (await client.get(f"{url}/nodes")).json()}
    assert lines["梯度下降"] == lines["牛顿法"] == [(parent["id"], "lift", None)] and lines["优化方法"] == []
    assert (await client.delete(f"/api/v1/nodes/{root}")).status_code == 400
    assert (await client.delete(f"/api/v1/nodes/{child['id']}")).status_code == 200
    assert (await client.delete(f"/api/v1/nodes/{root}")).status_code == 200
    left = (await client.get(f"{url}/nodes")).json()
    assert all(line["sourceId"] == parent["id"] for item in left for line in item["sources"])


async def test_data_from_a_version_without_lines_gets_them_once(tmp_path):
    path = tmp_path / "old.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    await init_db(engine)
    with sqlite3.connect(path) as db:  # 旧版本只写父节点，也不会清掉线
        db.execute("INSERT INTO regions (id, name, root_node_id, created_at) VALUES ('r', '区域', '上', '2026-01-01')")
        db.executemany(
            "INSERT INTO nodes (id, region_id, parent_id, fork_message_id, legacy_unanchored, abstraction_reason, title, depth, created_at) "
            "VALUES (?, 'r', ?, ?, ?, ?, ?, 0, '2026-01-01')",
            [("上", None, None, 0, "都求极值", "上"), ("根", "上", None, 0, None, "根"),
             ("甲", "根", "根1", 0, None, "甲"), ("更旧", "根", None, 1, None, "更旧")],
        )
        db.execute("INSERT INTO links (source_id, target_id, region_id, kind) VALUES ('根', '删掉的', 'r', 'branch')")
    for _ in range(2):
        await init_db(engine)
    with sqlite3.connect(path) as db:
        rows = db.execute("SELECT source_id, target_id, kind, through FROM links ORDER BY target_id").fetchall()
    await engine.dispose()
    assert sorted(rows) == sorted([
        ("上", "根", "lift", None), ("根", "甲", "branch", "根1"), ("根", "更旧", "branch", None),
    ])
