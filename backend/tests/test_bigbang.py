"""BigBang：报告看得到路径，引用全部真实，结构事实由程序计算。"""

import json
import re
from dataclasses import replace
from datetime import datetime, timedelta

import pytest

from domain.analysis import BigBangReport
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
from infra.repositories.study import StudyRepository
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


async def test_report_needs_comparable_evidence_even_after_five_rounds(db):
    await seed(db)
    llm = ScriptedLLM(json.dumps(report()))
    analysis = service(db, llm)
    # 五轮占位问题不能提供对照。删除至两轮也不会触发调用。
    for remove in ((), ("root-a2", "root-a3", "left-a1")):
        for item in remove:
            await MessageRepository(db).delete(item)
        assert (await analysis.bigbang.inspect("r"))["opportunity"] is None
        with pytest.raises(ConflictError, match="本次没有发送"):
            await analysis.generate_bigbang("r")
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
        nodes, messages, KnowledgeRepository(db), ReportRepository(db), llm, context, history_for(db), unit_of_work,
        study=StudyRepository(db),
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


async def comparison(db):
    # 模拟两处真实提交的问答。缺少完成步骤的旧题仍可阅读，不足以单独触发综合。
    for owner, index, minute, text, reply in (
        ("root", 4, 80, "固定电压时，为什么串联电阻增加会使电流下降？", "串联后的总电阻变大。"),
        ("left", 2, 90, "验证电压固定时，并联支路数量加倍会怎样影响电流？", "并联支路能同时导电。"),
    ):
        q, a = turn(owner, index, minute)
        await MessageRepository(db).save(replace(q, content=text))
        await MessageRepository(db).save(replace(a, content=reply))
        await history_for(db).record("r", "ask", owner, question=q.id, answer=a.id, status="completed")
    await db.commit()


def insight(*refs):
    return report(insight={
        "discovery": "连接方式改变等效电阻。",
        "known": "电源电压保持不变。",
        "added": "并联增加通路与串联增加阻力对总电流的影响相反。",
        "limit": "电源内阻可以忽略。",
        "verify": "比较两个相同电阻串联和并联时的总电流。",
        "source_ids": list(refs),
    })


async def test_report_is_saved_with_real_sources_and_counts_later_rounds(db):
    await seed(db)
    await comparison(db)
    llm = ScriptedLLM("好的，这是报告：\n```json\n" + json.dumps(insight("m2", "m4"), ensure_ascii=False) + "\n```")
    analysis = service(db, llm)
    plan = (await analysis.bigbang.inspect("r"))["opportunity"]
    assert plan["fits"] and not plan["hasStudy"] and len(plan["evidence"]) == 2
    for stale in (None, "stale"):
        with pytest.raises(ConflictError):
            await analysis.generate_bigbang("r", token=stale)
    assert llm.calls == []
    created = await analysis.generate_bigbang("r", token=plan["token"])
    assert len(llm.calls) == 1 and json.loads(llm.calls[0][1]["content"]) == plan["data"]
    assert created.content["insight"]["source_ids"] == ["root-a4", "left-a2"]
    assert not (await analysis.bigbang.inspect("r"))["opportunity"]
    view = await analysis.describe_report(await analysis.latest_bigbang("r"))
    assert view.report.content == created.content
    assert {(item.node_title, item.seq, item.role) for item in view.sources} == {
        ("标题root", 7, "user"), ("标题root", 8, "assistant"),
        ("标题left", 3, "user"), ("标题left", 4, "assistant"),
    }
    assert view.new_rounds == 0

    later = created.created_at + timedelta(minutes=1)
    await MessageRepository(db).save(Message("new-q", "right", "user", "新问题", later, seq=1))
    await MessageRepository(db).save(Message("new-a", "right", "assistant", "新回答", later, seq=2))
    view = await analysis.describe_report(await analysis.latest_bigbang("r"))
    assert view.new_rounds == 1
    await MessageRepository(db).delete("root-q4")
    withdrawn = await analysis.describe_report(await analysis.latest_bigbang("r"))
    assert withdrawn.report.stale and withdrawn.report.content["unavailable"]
    assert withdrawn.sources == [] and "insight" not in withdrawn.report.content


@pytest.mark.parametrize("answer", ['{"overview":"半截', "我不能回答", "[1, 2]", json.dumps(insight("m1", "m2"))])
async def test_unreadable_or_one_sided_output_preserves_the_legacy_report(db, answer):
    await seed(db)
    old = clean_report(report(), {"m1": "root-q1", "m2": "root-a1"})
    good = BigBangReport("old", "r", old, False, START)
    await ReportRepository(db).save(good)
    await comparison(db)
    llm = ScriptedLLM(answer)
    analysis = service(db, llm)
    plan = (await analysis.bigbang.inspect("r"))["opportunity"]
    with pytest.raises(AnalysisValidationError):
        await analysis.generate_bigbang("r", token=plan["token"])
    assert len(llm.calls) == 1
    assert await ReportRepository(db).list_by_region("r") == [good]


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
    first, = await analysis.extract_knowledge("root", "root-a1")
    assert [c.id for c in await analysis.extract_knowledge("root", "root-a2")] == [first.id]
    # 旧分支没有可核对的分叉时间。新卡不能沿同一原回答倒灌回去。
    assert await analysis.list_knowledge("deep") == []
    root = await NodeRepository(db).get_by_id("root")
    child = node("later", root, "root-a1", 80)
    await history_for(db).record("r", "branch", child.id, parent=root.id)
    await NodeRepository(db).save(child)
    for message in turn("later", 1, 81):
        await MessageRepository(db).save(message)
    await db.commit()
    assert [c.id for c in await analysis.extract_knowledge("later", "later-a1")] == [first.id]

    # 新分支可沿用分叉时已存在的祖先卡。删除原卡后，两侧各自新增的同文卡互不可见。
    await analysis.knowledge_repo.delete(first.id)
    replacement, = await analysis.extract_knowledge("root", "root-a3")
    assert await analysis.list_knowledge("deep") == await analysis.list_knowledge("later") == []
    deep, = await analysis.extract_knowledge("deep", "deep-a1")
    later, = await analysis.extract_knowledge("later", "later-a1")
    assert len({replacement.id, deep.id, later.id}) == 3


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
