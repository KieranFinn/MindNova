"""分支记忆：模型到底看得到什么、看不到什么。"""

import random
import uuid

import pytest
import pytest_asyncio

from domain.analysis import KnowledgeCard
from domain.datetime_utils import utc_now
from domain.message import Message
from domain.node import Node
from domain.node_summary import NodeSummary
from infra.repositories import KnowledgeRepository, MessageRepository, NodeRepository, NodeSummaryRepository
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.context_manager import ContextManager, ContextWindowConfig
from services.errors import ContextBudgetExceeded
from services.node_summaries import MessageSummarizer
from services.tokens import CharTokenEstimator
from tests.conftest import create_region, save_messages


class SummaryLLM:
    """记录每次被要求摘要的内容。"""

    def __init__(self, fail: bool = False):
        self.prompts: list[str] = []
        self.fail = fail

    async def chat_stream(self, messages, json_output=False):
        self.prompts.append(messages[-1]["content"])
        if self.fail:
            raise RuntimeError("LLM unavailable")
        yield f"第{len(self.prompts)}版摘要"


@pytest_asyncio.fixture
async def root(db):
    return (await create_region(db)).root_node_id


def manager(db, llm=None, max_messages=10, max_tokens=4000):
    return ContextManager(
        MessageRepository(db),
        NodeSummaryRepository(db),
        MessageSummarizer(llm or SummaryLLM()),
        SQLAlchemyUnitOfWork(db),
        NodeRepository(db),
        config=ContextWindowConfig(max_messages, max_tokens),
        knowledge_repo=KnowledgeRepository(db),
    )


async def say(db, node_id: str, role: str, content: str) -> Message:
    return await MessageRepository(db).save(
        Message(str(uuid.uuid4()), node_id, role, content, utc_now())
    )


async def branch(db, parent: Node | None, parent_id: str, anchor: Message, title: str) -> Node:
    node = Node(
        str(uuid.uuid4()),
        (await NodeRepository(db).get_by_id(parent_id)).region_id,
        parent_id,
        title,
        (parent.depth if parent else 0) + 1,
        utc_now(),
        fork_message_id=anchor.id,
    )
    await NodeRepository(db).save(node)
    return node


async def test_everything_is_sent_verbatim_while_it_fits(db, message_repo, root):
    await save_messages(message_repo, root, count=4)
    built = await manager(db).build(root)
    assert [item["content"] for item in built.messages] == [f"message-{i}" for i in range(4)]
    assert built.trace.own_messages == 4 and built.trace.summarized_nodes == ()


async def test_overflow_keeps_recent_turns_and_summarizes_the_rest(db, message_repo, summary_repo, root):
    await save_messages(message_repo, root, count=12)
    built = await manager(db).build(root)

    assert built.messages[0]["role"] == "system" and "第1版摘要" in built.messages[0]["content"]
    assert [item["content"] for item in built.messages[1:]] == [f"message-{i}" for i in range(2, 12)]
    assert built.trace.summarized_nodes == ("测试",)
    saved = await summary_repo.list_by_node(root)
    # 只溢出 2 条，但一次多压几轮，后面几轮就不用再调模型
    assert [(item.message_count, item.through_seq) for item in saved] == [(6, 6)]


async def test_summary_is_reused_for_several_rounds_and_never_leaves_a_gap(db, message_repo, summary_repo, root):
    llm = SummaryLLM()
    context = manager(db, llm)
    await save_messages(message_repo, root, count=12)
    calls = []
    for start in range(12, 32, 2):
        built = await context.build(root)
        calls.append(len(llm.prompts))
        raw = [item["content"] for item in built.messages if item["role"] != "system"]
        covered = max(item.through_seq for item in await summary_repo.list_by_node(root))
        # 每条消息要么在原文里，要么已经写进摘要
        assert int(raw[0].split("-")[1]) <= covered
        assert raw[-1] == f"message-{start - 1}"
        await save_messages(message_repo, root, count=2, start_index=start)
    assert calls == [1, 1, 1, 2, 2, 2, 3, 3, 3, 4]
    assert "已有的早期摘要" in llm.prompts[1] and "第1版摘要" in llm.prompts[1]


async def test_empty_node_has_empty_context(db, root):
    assert (await manager(db).build(root)).messages == []


async def test_failed_summary_falls_back_to_an_honest_digest(db, message_repo, summary_repo, root):
    await save_messages(message_repo, root, count=12)
    built = await manager(db, SummaryLLM(fail=True)).build(root)

    assert "摘录，未经模型整理" in built.messages[0]["content"]
    assert "message-0" in built.messages[0]["content"]
    assert len(built.messages) == 11
    assert await summary_repo.list_by_node(root) == []  # 摘录不当成摘要存起来


async def test_long_answers_are_summarized_instead_of_silently_dropped(db, root):
    """真实回答动辄两三千字。预算不够时压缩远处，而不是先扔掉摘要、再悄悄丢原文。"""
    for index in range(6):
        await say(db, root, "user", f"问题{index}")
        await say(db, root, "assistant", f"回答{index}" + "很长的内容" * 60)
    llm = SummaryLLM()
    context = manager(db, llm, max_messages=20, max_tokens=1000)
    built = await context.build(root)

    assert context.token_estimator.estimate_messages(built.messages) <= 1000
    assert "第1版摘要" in built.messages[0]["content"]
    assert "回答5" in built.messages[-1]["content"]
    assert "问题0" in llm.prompts[0]


async def test_summary_always_keeps_its_share_of_the_budget(db, root):
    """短消息很多时，原文能把预算填得几乎不剩；摘要的份额必须事先留好，不能靠碰巧剩下。"""
    for index in range(20):
        await say(db, root, "user", f"问题{index}" + "字" * 10)
        await say(db, root, "assistant", f"回答{index}" + "字" * 10)
    for budget in range(200, 240):
        context = manager(db, max_messages=100, max_tokens=budget)
        built = await context.build(root)
        assert "版摘要" in built.messages[0]["content"], f"预算 {budget} 时摘要被挤掉了"
        assert context.token_estimator.estimate_messages(built.messages) <= budget


async def test_sibling_branches_do_not_overwrite_each_others_summary(db, message_repo, summary_repo, root):
    messages = await save_messages(message_repo, root, count=24)
    llm = SummaryLLM()
    context = manager(db, llm, max_messages=4)
    stored = [await message_repo.get_by_id(message.id) for message in messages]
    early = await branch(db, None, root, stored[9], "早分叉")
    late = await branch(db, None, root, stored[21], "晚分叉")

    for _ in range(3):
        for node_id in (early.id, late.id, root):
            await context.build(node_id)
    assert len(llm.prompts) <= 3, "三条路径各压一次就够，不能互相覆盖后反复重算"


async def test_summary_beyond_the_anchor_is_never_used(db, message_repo, summary_repo, root):
    messages = await save_messages(message_repo, root, count=20)
    anchor = await message_repo.get_by_id(messages[13].id)
    child = await branch(db, None, root, anchor, "分支")
    await summary_repo.save(NodeSummary(str(uuid.uuid4()), root, "泄露了锚点之后的内容", 18, utc_now(), 18))
    llm = SummaryLLM()
    built = await manager(db, llm, max_messages=4).build(child.id)

    text = "\n".join(item["content"] for item in built.messages)
    assert "泄露" not in text and "第1版摘要" in text
    assert "message-13" in text
    everything = text + "\n".join(llm.prompts)
    for hidden in range(14, 20):
        assert f"message-{hidden}" not in everything


async def test_relevant_knowledge_is_carried_into_the_question(db, message_repo, root):
    messages = await save_messages(message_repo, root, count=20)
    stored = [await message_repo.get_by_id(message.id) for message in messages]
    child = await branch(db, None, root, stored[13], "分支")
    region_id = child.region_id

    async def card(name: str, source: Message, content: str) -> None:
        await KnowledgeRepository(db).save(
            KnowledgeCard(name, region_id, source.node_id, source.id, content, content, utc_now())
        )

    await card("relevant", stored[1], "光合作用把光能转成化学能")
    await card("unrelated", stored[3], "唐朝定都长安")
    await card("in-window", stored[13], "光合作用在叶绿体里进行")
    await card("after-anchor", stored[17], "光合作用需要二氧化碳")
    question = await say(db, child.id, "user", "光合作用的能量去哪了")

    built = await manager(db, max_messages=4).build(child.id, question.id)
    knowledge = built.messages[-2]
    assert built.trace.knowledge_ids == ("relevant",)
    assert knowledge["role"] == "system" and "光合作用把光能转成化学能" in knowledge["content"]
    assert built.messages[-1] == {"role": "user", "content": "光合作用的能量去哪了"}
    text = "\n".join(item["content"] for item in built.messages)
    assert "唐朝" not in text and "二氧化碳" not in text


async def test_retrying_an_old_question_does_not_see_later_messages(db, root):
    question = await say(db, root, "user", "第一问")
    await say(db, root, "user", "第二问")
    await say(db, root, "assistant", "第二答")
    built = await manager(db).build(root, question.id)
    assert [item["content"] for item in built.messages] == ["第一问"]


async def test_oversized_question_is_rejected_up_front(db, root):
    context = manager(db, max_tokens=50)
    context.assert_fits("短问题")
    with pytest.raises(ContextBudgetExceeded, match="太长"):
        context.assert_fits("长" * 60)


async def test_random_trees_stay_within_budget_and_never_leak(db, root):
    """随机生成多层分支，逐个节点检查三条不变量：不超预算、本轮只出现一次、看不到不该看的。"""
    rng = random.Random(20261222)
    nodes = [(await NodeRepository(db).get_by_id(root), None)]
    said: dict[str, list[Message]] = {root: []}
    for step in range(60):
        node, _ = rng.choice(nodes)
        answers = [m for m in said[node.id] if m.role == "assistant"]
        if answers and rng.random() < 0.25 and len(nodes) < 12:
            anchor = rng.choice(answers)
            child = await branch(db, node, node.id, anchor, f"n{len(nodes)}")
            nodes.append((child, anchor))
            said[child.id] = []
            continue
        tag = f"<{node.id[:8]}#{step}>"
        said[node.id].append(await say(db, node.id, "user", f"{tag}问" + "字" * rng.randint(0, 40)))
        said[node.id].append(await say(db, node.id, "assistant", f"{tag}答" + "字" * rng.randint(0, 300)))

    by_id = {node.id: (node, anchor) for node, anchor in nodes}
    for node, _ in nodes:
        allowed: set[str] = set()
        current, limit = node, None
        while current:
            allowed |= {m.content for m in said[current.id] if limit is None or m.seq <= limit}
            _, anchor = by_id[current.id]
            limit = anchor.seq if anchor else None
            current = by_id[current.parent_id][0] if current.parent_id else None
        question = await say(db, node.id, "user", f"本轮问题 {node.id}")
        llm = SummaryLLM()
        budget = rng.choice([120, 400, 1500])
        context = manager(db, llm, max_messages=rng.choice([2, 4, 10]), max_tokens=budget)
        built = await context.build(node.id, question.id)

        assert context.token_estimator.estimate_messages(built.messages) <= budget
        assert sum(item["content"] == question.content for item in built.messages) == 1
        raw = {item["content"] for item in built.messages[:-1] if item["role"] != "system"}
        assert raw <= allowed
        hidden = {m.content for messages in said.values() for m in messages} - allowed
        for prompt in llm.prompts:
            assert not any(content in prompt for content in hidden)


def test_char_token_estimator_counts_by_category():
    """CharTokenEstimator 应按字符类别估算 token。"""
    estimator = CharTokenEstimator()
    # 中文字符：1 token/字
    assert estimator.estimate("你好世界") == 4
    # 英文+空格：1 token / 4 字符
    assert estimator.estimate("hello world") == 2  # 11 * 0.25 = 2.75 -> 2
    # 空字符串
    assert estimator.estimate("") == 0


def test_char_token_estimator_messages_adds_overhead():
    """estimate_messages 应为每条消息增加角色/格式开销。"""
    estimator = CharTokenEstimator()
    messages = [
        {"role": "system", "content": "system prompt"},
        {"role": "user", "content": "你好"},
    ]
    # system: int(13 * 0.25)=3 + 3 = 6
    # user: 2 + 3 = 5
    assert estimator.estimate_messages(messages) == 11
