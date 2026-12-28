"""合成材料下的练习兼容、证据与续题边界。不依赖真实用户内容或模型。"""
import json
from dataclasses import replace
from types import SimpleNamespace
from uuid import uuid4

import pytest

from domain.operation import fingerprint_of
from domain.practice import INITIAL, REFILL, Practice, build_deck
from domain.practice_case import Task, coverage
from domain.practice_queue import Move, apply, assistance, can_extend, extend, guidance, validate
from infra.repositories.practice import _progress, _read
from services.answer_context import Material
from services.errors import InvalidReferenceError
from services.learning import lesson_input, option_targets
from services.practice_activity import record_move


def _question(i):
    return {
        "topic": f"条件 {i%3}", "mode": "迁移" if i >= 3 else "巩固",
        "prompt": f"初始有 {i} 份，再加入两份。一共有多少份？", "clue": "再加入两份",
        "answer": {"text": str(i+2), "why": "在原数量上加二。"},
        "others": [{"text": str(i+1), "why": "只加了一份。"}, {"text": str(i), "why": "没有计入新增的份数。"}],
    }


def _deck():
    identifier = str(uuid4())
    raw = {"title": "条件变化", "items": [_question(i) for i in range(INITIAL)]}
    title, items = build_deck(raw, (), identifier)
    return Practice(identifier, "n", "m", "f"*16, 1, title, 1, items, [[]], 0, [list(range(len(items)))])


def _move(row, kind="pick", correct=True):
    q = row.items[row.order[row.cursor]]
    option = q["options"][(q["correct"]+int(not correct))%3]["id"] if kind == "pick" else None
    return Move(kind, row.revision, str(uuid4()), q["id"], option)


def _next(row, kind="pick", correct=True):
    result = apply(row, _move(row, kind, correct))
    validate(result)
    return result


def _raw(row):
    return SimpleNamespace(id=row.id, node_id=row.node_id, message_id=row.message_id,
                           source_revision=row.source_revision, number=row.number, revision=row.revision,
                           cursor=row.cursor, title=row.title, items=json.dumps(row.items), rounds=_progress(row))


def test_old_six_with_multiple_retry_orders_keep_the_original_meaning():
    items = [{"topic": "目标 "+str(i%2), "prompt": "原题 "+str(i), "clue": "",
              "options": [{"text": "选项 "+str(n), "why": "理由 "+str(n)} for n in range(3)],
              "correct": 0, "bridge": "再想一步" if i>=4 else ""} for i in range(6)]
    raw = _raw(_deck())
    raw.items = json.dumps(items)
    raw.rounds = json.dumps([[1, 0, 1, 1, 0, 0], [0, 1, 0], [0]])
    raw.cursor, raw.revision = 1, 13
    result = _read(raw)
    assert result.legacy and result.orders == [[0,2,1,3,4,5], [0,1,3], [1]]
    assert _read(raw).items == result.items
    assert assistance(result, 0) == "unknown"
    assert not can_extend(result, automatic=False)
    restarted = apply(result, Move("retry", result.revision, "new"))
    assert _read(_raw(restarted)) == restarted
    assert len(restarted.order) == 6 and restarted.cursor == 0


def test_real_question_and_option_ids_do_not_move_with_display_order():
    original = _deck()
    first = _move(original, correct=False)
    updated = apply(original, first)
    assert updated.order[:2] == [0, 3]
    assert len(updated.items) == INITIAL == 5
    assert updated.items == original.items and _read(_raw(updated)) == updated
    assert updated.receipt == fingerprint_of(vars(first))
    bad = replace(first, revision=updated.revision, request_id="stale")
    with pytest.raises(ValueError):
        apply(updated, bad)
    with pytest.raises(ValueError):
        apply(updated, replace(_move(updated), option_id=first.option_id))
    with pytest.raises(ValueError):
        apply(updated, Move("retry", updated.revision, "incomplete"))


def test_hint_reveal_and_new_attempts_have_distinct_evidence():
    row = _deck()
    row = _next(row, "hint")
    assert assistance(row, 0) == "hint" and row.cursor == 0
    row = _next(row)
    assert assistance(row, 0) == "hint" and row.order[2] == 3
    row = _next(row, "reveal")
    row = _next(row)
    assert assistance(row, 1) == "revealed"
    assert assistance(row, 2) == "none"
    while row.cursor < len(row.order):
        row = _next(row)
    repeat = apply(row, Move("retry", row.revision, "again"))
    assert assistance(repeat, 0) == "retry"
    assert repeat.rounds[0] == row.rounds[0] and repeat.orders[0] == row.orders[0]


def test_delayed_recheck_is_a_repeat_not_an_independent_success():
    row = _next(_deck(), correct=False)
    row = _next(row, correct=False)
    while row.cursor < INITIAL:
        row = _next(row)
    assert row.cursor < len(row.order)
    assert row.order[-1] in row.order[:2] and assistance(row, row.cursor) == "retry"
    row = _next(row)
    assert row.cursor == len(row.order) == INITIAL+1


def test_refill_does_not_erase_in_flight_work_and_cannot_automatically_repeat():
    row = _deck()
    assert not can_extend(row, automatic=True)
    for _ in range(3):
        row = _next(row)
    assert can_extend(row, automatic=True)
    raw = {"title": "变式", "items": [_question(i+8) for i in range(REFILL)]}
    _, items = build_deck(raw, tuple(q["prompt"] for q in row.items), row.id, offset=len(row.items))
    latest = _next(row)
    extra = extend(latest, items)
    validate(extra)
    assert extra.order[:len(latest.order)] == latest.order
    assert extra.cursor == latest.cursor and extra.rounds == latest.rounds
    assert _read(_raw(extra)) == extra
    assert not can_extend(extra, automatic=True)
    assert len({q["id"] for q in extra.items}) == len(extra.items)


def test_only_local_option_aliases_and_approved_concepts_are_available_for_generation():
    row = _next(_deck(), correct=False)
    for compact in (True, False):
        brief = json.dumps(Task(row,0).brief(1,compact))
        assert row.id not in brief and row.items[0]["id"] not in brief
        assert all(o["id"] not in brief for o in row.items[0]["options"])
        assert "choice" not in brief and "assistance" not in brief
    assert guidance(row) == [{"concept":row.items[0]["topic"], "direction":"变式"}]
    q = row.items[0]
    index = (q["correct"]+1) % 3
    option = q["options"][index]["id"]
    old = SimpleNamespace(targets={str(index):1})
    new = SimpleNamespace(targets={option:1})
    assert option_targets(q,old,2) == option_targets(q,new,2) == {option:1}
    assert option_targets(q,new,1) is None
    assert option_targets(row.items[1],new,2) is None


def test_marking_disputed_preserves_attempt_but_removes_it_from_guidance():
    row = _next(_deck(), correct=False)
    disputed = apply(row, Move("dispute", row.revision, "flag", row.items[0]["id"]))
    assert disputed.rounds == row.rounds and disputed.disputed == [0]
    assert not guidance(disputed)
    assert _read(_raw(disputed)) == disputed


def test_short_batches_need_an_explicit_gap_and_duplicates_are_refused():
    raw = {"title":"简短", "items":[_question(0)]}
    with pytest.raises(ValueError):
        build_deck(raw, (), "test")
    raw["insufficient"] = True
    _, items = build_deck(raw, (), "test")
    assert len(items) == 1
    with pytest.raises(ValueError):
        build_deck(raw, (items[0]["prompt"],), "test")
    with pytest.raises(ValueError):
        build_deck({**raw, "items": raw["items"]*2}, (), "test")


async def test_evidence_has_original_option_and_display_position_after_reordering():
    class Recorder:
        saved = []

        async def record(self, **kw):
            self.saved.append(kw)
            return len(self.saved)

    store = Recorder()
    row = _next(_deck(), correct=False)
    action = _move(row)
    updated = apply(row, action)
    await record_move(store, "r", row, updated, action, None)
    event, = store.saved
    data = event["evidence"]
    assert event["kind"] == "practice.answered" and event["version"] == updated.revision
    assert event["subject_id"] == row.id and event["operation_id"] == action.request_id
    assert data["questionId"] == row.items[3]["id"] and data["number"] == 2
    assert data["optionIds"][data["choice"]] == action.option_id
    assert data["assistance"] == "none" and data["round"] == 1



def test_coverage_never_shows_an_unanswered_case_or_a_solution():
    row = _next(_deck())
    links = [SimpleNamespace(practice_id=row.id, question=i, figure_id=f"diagram-{i}") for i in range(3)]
    summary = coverage(row, links)
    assert summary["answered"] == [{"number":1, "views":["diagram-0"]}]
    assert summary["pendingLinked"] == 2 and summary["pendingGaps"] == 2
    assert "diagram-1" not in json.dumps(summary)
    assert set(summary) == {"practiceId", "number", "answered", "pendingLinked", "pendingGaps"}


def test_disputed_pending_recheck_does_not_require_another_answer():
    row = _next(_deck(), correct=False)
    row = _next(row, correct=False)
    while row.cursor < INITIAL:
        row = _next(row)
    disputed = row.order[row.cursor]
    updated = apply(row, Move("dispute", row.revision, "flag", row.items[disputed]["id"]))
    assert updated.rounds == row.rounds and len(updated.order) == row.cursor
    assert _read(_raw(updated)) == updated


def test_tiny_context_keeps_the_figure_without_accepting_unsent_problem_routes():
    batch = _deck()
    tasks = [Task(batch,0)]
    material = Material("看什么", "数量变化", "q", "v", None, ())
    profile = SimpleNamespace(input_budget=200, output_limit=None)
    messages = lesson_input(material, profile, "画图", {"figure":{}}, tasks)
    assert not tasks and "exercises" not in json.loads(messages[1]["content"])
    with pytest.raises(InvalidReferenceError):
        lesson_input(material, profile, "路径", {"views":[]}, [Task(batch,0)])
