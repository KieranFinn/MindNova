"""BigBang：报告看得到路径，引用全部真实，结构事实由程序计算。"""

import json
import re
from datetime import datetime, timedelta

import pytest

from domain.message import Message
from domain.model_json import read_object
from domain.node import Node
from domain.region_snapshot import build_snapshot
from domain.report_content import InvalidReport, clean_report
from infra.repositories import (
    KnowledgeRepository,
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    ReportRepository,
)
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.analysis_service import AnalysisService
from services.context_manager import ContextManager
from services.errors import AnalysisValidationError, ConflictError
from services.node_summaries import MessageSummarizer
from services.tokens import CharTokenEstimator
from tests.conftest import history_for

START = datetime(2026, 1, 1)
COST = CharTokenEstimator().estimate


def node(name: str, parent: Node | None = None, anchor: str | None = None, minute: int = 0) -> Node:
    return Node(name, "r", parent.id if parent else None, f"标题{name}", parent.depth + 1 if parent else 0,
                START + timedelta(minutes=minute), fork_message_id=anchor)


def turn(owner: str, index: int, minute: int, size: int = 10) -> list[Message]:
    at = START + timedelta(minutes=minute)
    return [
        Message(f"{owner}-q{index}", owner, "user", f"{owner}问{index}", at, seq=index * 2 - 1),
        Message(f"{owner}-a{index}", owner, "assistant", f"{owner}答{index}" + "长" * size, at + timedelta(seconds=5), seq=index * 2),
    ]


def sample_region(size: int = 10):
    root = node("root")
    left = node("left", root, "root-a1", 20)
    deep = node("deep", left, "left-a1", 30)
    right = node("right", root, "root-a1", 40)
    messages = (
        turn("root", 1, 1, size) + turn("root", 2, 50, size) + turn("root", 3, 60, size)
        + turn("left", 1, 21, size) + turn("deep", 1, 31, size)
    )
    return [right, deep, left, root], messages


def test_snapshot_shows_the_path_not_just_messages():
    nodes, messages = sample_region()
    snapshot = build_snapshot(nodes, messages, COST, 10_000)
    lines = snapshot.text.splitlines()

    assert lines[0] == "SOURCE_IDS=" + ",".join(f"m{i}" for i in range(1, 11))
    # 树按深度优先排列，并写清每个分支从哪条回答分出来
    tree = [line.strip() for line in lines if line.strip().startswith("- n")]
    assert tree == [
        "- n1「标题root」3 轮",
        "- n2「标题left」1 轮，从 m2 这条回答分叉",
        "- n3「标题deep」1 轮，从 m4 这条回答分叉",
        "- n4「标题right」0 轮，从 m2 这条回答分叉",
    ]
    # 编号就是时间顺序：root 第二轮发生在两个分支之后
    assert snapshot.aliases["m2"] == "root-a1"
    assert snapshot.aliases["m3"] == "left-q1"
    assert snapshot.aliases["m7"] == "root-q2"


def test_dense_and_sparse_areas_are_counted_not_guessed():
    nodes, messages = sample_region()
    stats = build_snapshot(nodes, messages, COST, 10_000).stats
    assert (stats["nodes"], stats["rounds"], stats["max_depth"]) == (4, 5, 2)
    assert [item["node_id"] for item in stats["dense"]] == ["root"]
    assert [item["node_id"] for item in stats["sparse"]] == ["deep", "right"]
    assert stats["coverage"] == {"included": 10, "total": 10, "shortened": 0}


@pytest.mark.parametrize("budget", [60, 200, 600, 2_000])
def test_snapshot_respects_the_budget_and_says_what_it_cut(budget):
    nodes, messages = sample_region(size=3_000)
    snapshot = build_snapshot(nodes, messages, COST, budget)
    coverage = snapshot.stats["coverage"]
    listed = snapshot.text.splitlines()[0].removeprefix("SOURCE_IDS=").split(",")
    assert coverage["total"] == 10 and coverage["included"] == len(listed) >= 1
    assert coverage["shortened"] > 0 or coverage["included"] < 10
    assert "【说明】记录较长" in snapshot.text
    body = snapshot.text.split("【对话】\n", 1)[1]
    assert set(re.findall(r"^\[(m\d+)\]", body, re.M)) == set(listed)
    if budget >= 600:
        assert COST(snapshot.text) <= budget * 1.1


def report(**overrides):
    base = {
        "overview": "概览",
        "path": [{"step": "从定义转向反例", "source_ids": ["m1"]}],
        "patterns": [{"title": "先问定义", "evidence": "两次", "source_ids": ["m1", "m2"]}],
        "themes": [{"title": "主题", "summary": "说明", "source_ids": ["m2"]}],
        "relations": [{"from": "甲", "to": "乙", "description": "乙来自甲", "source_ids": ["m2"]}],
        "blind_spots": [{"title": "没问成本", "why": "一直在谈收益", "source_ids": []}],
        "unresolved_questions": [{"question": "为什么", "source_ids": ["m1"]}],
        "next_steps": [{"question": "反过来呢", "why": "没试过", "source_ids": ["m2"]}],
        "source_ids": ["m1", "m2"],
    }
    return {**base, **overrides}


ALIASES = {"m1": "真实ID-1", "m2": "真实ID-2"}


def test_report_citations_become_real_message_ids():
    content = clean_report(report(), ALIASES)
    assert content["patterns"][0]["source_ids"] == ["真实ID-1", "真实ID-2"]
    assert content["blind_spots"][0] == {"title": "没问成本", "why": "一直在谈收益", "source_ids": []}
    assert content["source_ids"] == ["真实ID-1", "真实ID-2"]


def test_report_accepts_the_ways_models_actually_write_citations():
    content = clean_report(
        report(themes=[{"title": "主题", "source_ids": "[m1], M2"}], relations=None, source_ids=[]),
        ALIASES,
    )
    assert content["relations"] == []
    assert content["themes"][0]["source_ids"] == ["真实ID-1", "真实ID-2"]
    assert content["themes"][0]["summary"] == ""


def test_invented_citations_do_not_count_and_their_claims_disappear():
    content = clean_report(report(
        themes=[{"title": "编的", "source_ids": ["m9"]}, {"title": "半真", "source_ids": ["m9", "m1"]}],
        next_steps=[{"question": "x", "source_ids": [3]}],
    ), ALIASES)
    assert [(item["title"], item["source_ids"]) for item in content["themes"]] == [("半真", ["真实ID-1"])]
    assert content["next_steps"][0]["source_ids"] == []
    with pytest.raises(InvalidReport):
        clean_report({"overview": "全是编的", "themes": [{"title": "x", "source_ids": ["m9"]}]}, ALIASES)


def test_internal_numbers_never_show_up_in_the_text():
    content = clean_report(report(overview="你没有回到m2提出的条件（m1、m2），也没用 M4 芯片。"), ALIASES)
    assert content["overview"] == "你没有回到第 2 条消息提出的条件，也没用 M4 芯片。"


@pytest.mark.parametrize("text", [
    '好的：```json\n{"a": "他说"定义"很重要", "b": ["x"]}\n```',
    '{"a": "他说\\"定义\\"很重要", "b": ["x",],}',
    '{"a": "他说"定义"很重要",\n "b": ["x"]}',
])
def test_small_mistakes_in_model_json_are_repaired(text):
    assert read_object(text) == {"a": '他说"定义"很重要', "b": ["x"]}


@pytest.mark.parametrize("text", ["", "   ", "我不能回答", '{"a": "半截', '{"a": "x", "b": [', "[1]"])
def test_cut_off_json_is_not_guessed(text):
    assert read_object(text) is None


async def test_report_needs_three_rounds_and_does_not_call_the_model_before(db):
    await seed(db)
    for item in ("root-a2", "root-a3", "left-a1"):
        await MessageRepository(db).delete(item)
    llm = ScriptedLLM(json.dumps(report()))
    with pytest.raises(ConflictError, match="聊满 3 轮"):
        await service(db, llm).generate_bigbang("r")
    assert llm.calls == []


def test_claims_without_a_source_are_dropped_not_shown():
    content = clean_report(report(patterns=[{"title": "凭空的论断", "source_ids": []}]), ALIASES)
    assert content["patterns"] == []


@pytest.mark.parametrize(
    "broken",
    [
        report(overview=" "),
        report(path="不是列表"),
        {"overview": "只有概览", "source_ids": []},
    ],
)
def test_invalid_reports_are_rejected_as_a_whole(broken):
    with pytest.raises(InvalidReport):
        clean_report(broken, ALIASES)


class ScriptedLLM:
    def __init__(self, answer: str):
        self.answer = answer
        self.calls: list[list[dict[str, str]]] = []

    async def chat_stream(self, messages, json_output=False):
        self.calls.append(messages)
        yield self.answer


def service(db, llm):
    unit_of_work = SQLAlchemyUnitOfWork(db)
    nodes, messages = NodeRepository(db), MessageRepository(db)
    context = ContextManager(messages, NodeSummaryRepository(db), MessageSummarizer(llm), unit_of_work, nodes)
    return AnalysisService(
        nodes, messages, KnowledgeRepository(db), ReportRepository(db), llm, context, history_for(db), unit_of_work
    )


async def seed(db):
    from domain.region import Region
    from infra.repositories import RegionRepository

    nodes, messages = sample_region()
    await RegionRepository(db).save(Region("r", "区域", None, "root", START))
    for item in nodes:
        await NodeRepository(db).save(item)
    for item in messages:
        await MessageRepository(db).save(item)
    await db.commit()


async def test_report_is_saved_with_real_sources_and_counts_later_rounds(db):
    await seed(db)
    llm = ScriptedLLM("好的，这是报告：\n```json\n" + json.dumps(report(), ensure_ascii=False) + "\n```")
    analysis = service(db, llm)
    created = await analysis.generate_bigbang("r")
    assert "从 m2 这条回答分叉" in llm.calls[0][1]["content"]

    view = await analysis.describe_report(await analysis.latest_bigbang("r"))
    assert view.report.content == created.content
    assert [(item.node_title, item.seq, item.role) for item in view.sources] == [
        ("标题root", 1, "user"), ("标题root", 2, "assistant"),
    ]
    assert view.new_rounds == 0

    later = created.created_at + timedelta(minutes=1)
    await MessageRepository(db).save(Message("new-q", "right", "user", "新问题", later, seq=1))
    await MessageRepository(db).save(Message("new-a", "right", "assistant", "新回答", later, seq=2))
    await MessageRepository(db).delete("root-q1")
    view = await analysis.describe_report(await analysis.latest_bigbang("r"))
    assert view.new_rounds == 1
    assert [item.message_id for item in view.sources] == ["root-a1"], "已删除的来源不再给出跳转"


@pytest.mark.parametrize("answer", ['{"overview":"半截', "我不能回答", "[1, 2]"])
async def test_unreadable_model_output_does_not_replace_the_last_report(db, answer):
    await seed(db)
    good = await service(db, ScriptedLLM(json.dumps(report()))).generate_bigbang("r")
    with pytest.raises(AnalysisValidationError):
        await service(db, ScriptedLLM(answer)).generate_bigbang("r")
    assert (await ReportRepository(db).latest("r")).id == good.id


async def test_follow_ups_and_knowledge_know_the_question_and_the_path(db):
    await seed(db)
    llm = ScriptedLLM('{"questions": ["反例呢？", "反例呢？", " "]}')
    assert await service(db, llm).follow_ups("deep", "deep-a1") == ["反例呢？"]
    prompt = llm.calls[0][1]["content"]
    assert "PATH=标题root › 标题left › 标题deep" in prompt
    assert "QUESTION=deep问1" in prompt and "ANSWER=deep答1" in prompt

    llm = ScriptedLLM('{"cards": [{"content": "List  推导式"}, {"content": "list 推导式"}]}')
    cards = await service(db, llm).extract_knowledge("root", "root-a1")
    assert [(card.content, card.source_message_id) for card in cards] == [("List  推导式", "root-a1")]
    assert "QUESTION=root问1" in llm.calls[0][1]["content"]


async def test_same_knowledge_is_not_repeated_along_one_path_but_siblings_stay_separate(db):
    await seed(db)
    analysis = service(db, ScriptedLLM('{"cards": [{"content": "同一条知识"}]}'))
    await analysis.extract_knowledge("root", "root-a1")
    assert len(await analysis.extract_knowledge("root", "root-a2")) == 1
    assert len(await analysis.extract_knowledge("deep", "deep-a1")) == 1, "祖先已有，分支里不再重复"

    # 根节点第三轮在分叉点之后，两个分支都看不到它，所以分支可以有自己的一条
    await analysis.knowledge_repo.delete((await analysis.list_knowledge("root"))[0].id)
    await analysis.extract_knowledge("root", "root-a3")
    assert await analysis.list_knowledge("deep") == []
    assert len(await analysis.extract_knowledge("deep", "deep-a1")) == 1


async def test_wrong_knowledge_can_be_deleted_only_from_where_it_is_visible(db):
    await seed(db)
    analysis = service(db, ScriptedLLM('{"cards": [{"content": "记错的知识"}]}'))
    card = (await analysis.extract_knowledge("root", "root-a3"))[0]
    with pytest.raises(ValueError, match="不可见"):
        await analysis.delete_knowledge("deep", card.id)
    await analysis.delete_knowledge("root", card.id)
    assert await analysis.list_knowledge("root") == []


def test_report_formula_repair_preserves_escapes_and_never_completes_truncated_content():
    text = r'{"overview":"\(\alpha+1\)，中文\u4e00\n换行与\"合法转义\"和\\路径","path":[]}'
    result = read_object(text)
    assert result == {"overview": "\\(\\alpha+1\\)，中文一\n换行与\"合法转义\"和\\路径", "path": []}
    assert read_object(text[:-1]) is None
    assert read_object(r'{"a":"不完整\u4ef"}') is None
    assert read_object('{"a":' + '[' * 3000 + ']' * 3000 + '}') is None


@pytest.mark.parametrize("text", [r'{"a":"\uDD00"}', '{"b":NaN}', '{"x":[Infinity]}', '{"a":' + '1' * 12000 + '}'])
def test_unusable_model_values_are_rejected_before_persistence(text):
    assert read_object(text) is None
