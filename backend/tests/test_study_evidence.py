"""只用临时合成题和内存库，核对人物判断和路径引用的边界。"""
from dataclasses import replace

import pytest
from sqlalchemy import update

from domain.datetime_utils import utc_now
from domain.insights import TurnHint, assess, common_clue
from domain.insight_port import Reading, Trace
from domain.study import StudyFact
from infra.schema import DBPracticeCase
from services.answer_context import Source
from services.insight_service import _followup
from services.learning import option_targets, view_info
from services.practice_activity import case_evidence
from tests.test_mkl import _material, _setup, _walk


def attempt(seq, correct=False, **fields):
    prompts = ("仓库收到一批新货后，如何计算总量？", "两个水桶里的水倒入同一池子，总量是多少？",
               "先有一份原料，再加入两袋配料，合计多少？")
    data = {"concept": "合并增量", "prompt": prompts[seq % 3], "mode": "迁移", "assistance": "none",
            "options": ["合并", "忽略", "减少"], "choice": int(not correct), "correct": 0, "attempt": 1,
            "questionId": f"q{seq}", "explanation": "应合并增量与初始量，不能漏掉新加入的量。"}
    return StudyFact(seq, utc_now(), "r", "n", "m", "source", "practice.answered", "p",
                     seq, f"operation-{seq}", "user", {**data, **fields})


def test_generic_explanation_words_do_not_make_a_shared_clue():
    first = attempt(1, explanation="This option is incorrect because")
    later = attempt(2, explanation="The correct option should be this")
    assert common_clue(first, later) is None
    assert not assess([first, later], [], []).prompt
    # 判据含有相同的字符串片段时不误删。
    assert common_clue(attempt(1, explanation="answerability"), attempt(2, explanation="answerability")) == "answerability"


def test_shared_position_alone_must_reference_the_same_figure_and_structure():
    props = {"explanation": "", "framework": "one", "figureId": "primary", "caseTargets": ["node-0"]}
    first = attempt(1, **props)
    assert common_clue(first, attempt(2, **props))
    for other in ({"figureId": "other"}, {"framework": "changed"}, {"caseTargets": ["node-1"]}):
        assert common_clue(first, attempt(2, **{**props, **other})) is None


def test_contrary_conditions_cannot_become_transfer_even_with_matching_words():
    a = attempt(1, True, concept="上界 x ≤ y")
    b = attempt(2, True, concept="上界 x ≥ y")
    item = assess([a, b], [], [])
    assert not item or not item.prompt


@pytest.mark.parametrize("question", ["我在找反例，继续推演", "答案可能有误，先核对", "我已经明白了", "另一个问题"])
def test_research_or_resolution_yields_to_user(question):
    pair = [attempt(1), attempt(2)]
    assert assess(pair, [], []).state == "contrast" and assess(pair, [], []).prompt
    assert not assess(pair, [], [TurnHint(3, question, "m2", "说明")]).prompt
    assert assess([*pair, replace(pair[-1], seq=3, kind="practice.disputed")], [], []).state == "review"
    assert assess([pair[0], replace(pair[1], node_id="other")], [], []) is None


def test_assistance_retries_and_repeated_stems_are_not_new_independent_evidence():
    first = attempt(1, True)
    for other in ({"attempt": 2}, {"assistance": "hint"}, {"assistance": "revealed"},
                  {"prompt": "第 1 题：" + first.evidence["prompt"]}):
        second = attempt(2, True, **other)
        assert not assess([first, second], [], []).prompt
    independent = attempt(2, True)
    assert assess([first, independent], [], []).state == "transfer"
    assert assess([attempt(1, assistance="hint"), independent], [], []).state == "resolved"


def test_followup_compares_new_independent_attempt_and_rechecks_later_dispute():
    first, second = attempt(1), attempt(2)
    observed = assess([first, second], [], [])
    action = Trace(observed.token, observed.scope, (1,2), "contrast", None, 2, "completed", "m2", 3, True)
    retry = attempt(4, True, assistance="hint", prompt="两辆车运来的货物合计多少？")
    data = Reading(True, True, 5, [observed], {1:first,2:second,4:retry}, {}, None)
    assert "还不能" in _followup(observed, action, data)["result"]
    data.facts[5] = attempt(5, True, prompt="将新采集的两组样本汇总，如何求总数？")
    result = _followup(observed, action, data)
    assert "首次独立答对" in result["result"] and result["edited"]
    assert [r["seq"] for r in result["evidence"]] == [1,2,5]
    data.facts[6] = replace(data.facts[5], seq=6, kind="practice.disputed")
    assert "存疑" in _followup(observed, action, replace(data,through=6))["result"]


async def test_missing_parent_blocks_case_for_both_playback_and_evidence(db):
    units = await _setup(db)
    _, row, links, service = await _material(db, units)
    key = links[0].id
    assert await case_evidence(service.learning, row, 0, key, 1)
    # 指向另一道题的结果，不能成为本题可用的上游案例。
    await db.execute(update(DBPracticeCase).where(DBPracticeCase.id==key).values(from_case=links[1].id))
    await db.commit()
    assert key not in {link.id for link in await service.learning.available(row)}
    assert not await case_evidence(service.learning, row, 0, key, 1)


async def test_figure_first_and_exercises_first_link_the_same_question_only(db):
    units = await _setup(db)
    figure, row, links, service = await _material(db, units)
    source = Source(row.node_id, "r", row.message_id, row.source_revision)
    views = await service.learning.views(source.node_id, source.message_id)
    assert views[0].id == figure.id
    assert view_info(views)[0]["adjacency"]
    tasks = await service.learning.tasks(source)
    assert len(tasks) == 5 and not await service.learning.tasks(replace(source, revision="old"))
    assert tasks[0].brief(1)["answer"]["text"] == "2"
    route = {"q":1, "view":0, "answer":"2", "trace":_walk(0)["steps"]}
    plan = await service.learning.prepare(source, views, {1:figure.spec}, tasks,
        [route, {**route,"q":2}, {**route,"view":1}])
    assert not plan.additions and len(plan.links) == 1
    assert plan.links[0].question_id == links[0].question_id
    item = row.items[0]
    wrong = (item["correct"] + 1) % 3
    key = item["options"][wrong]["id"]
    assert option_targets(item, replace(links[0], targets={str(wrong):1}), 2) == {key:1}
    assert option_targets(item, replace(links[0], targets={str(wrong):1, key:0}), 2) is None
