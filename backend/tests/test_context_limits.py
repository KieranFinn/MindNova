"""两条上下文路径共享的预算与截止点。只用独立内存库和合成问答。"""
from unittest.mock import AsyncMock, Mock

import pytest

from domain.context_policy import Restrictions, ordinal, task_kind
from domain.figures import Instruction
from domain.references import Grant, Reference
from domain.study import StudyChoice
from services.context_manager import ContextWindowConfig
from services.study_context import Material
from tests.test_context_manager import branch, manager, root  # noqa: F401
from tests.test_context_native import exchange, local


@pytest.mark.parametrize("make", [manager, local])
async def test_retry_bounds_the_read_before_materializing_later_turns(db, root, make, monkeypatch):
    anchor = await exchange(db, root, "分叉之前", "可见前提")
    child = await branch(db, None, root, anchor, "本支")
    sibling = await branch(db, None, root, anchor, "另一支")
    await exchange(db, root, "分叉以后", "不应读取")
    await exchange(db, sibling.id, "另一支的问题", "不应读取")
    await exchange(db, child.id, "已知条件", "可见结果")
    for i in range(10):
        await exchange(db, child.id, f"后来的问题 {i}", "更晚的内容")
    ctx = make(db)
    completed = ctx.message_repo.completed_in
    counts = []

    async def load(limits):
        assert set(limits) == {root, child.id}
        group = await completed(limits)
        counts.append(len(group[child.id]))
        return group

    monkeypatch.setattr(ctx.message_repo, "completed_in", load)
    for before in (1, 3, None):
        plan = await ctx.plan(child.id, "继续", before=before)
        assert [m.content for m in plan.segments[0][1]] == ["分叉之前", "可见前提"]
        assert len(plan.segments[1][1]) == (before - 1 if before else 22)
    print(make.__name__, "首问重试、第三条重试、未截取时本支读取的消息数", counts)
    assert counts == [0, 2, 22]


@pytest.mark.parametrize("make", [manager, local])
async def test_mandatory_materials_and_study_share_one_budget(db, root, make, monkeypatch):
    ctx = make(db)
    await exchange(db, root, "已知长度", "约束是三米。")
    study = local(db).study
    ctx.study = study
    study.select = AsyncMock(return_value=Material("已确认的本支材料"))
    prompt = "继续求解"
    opening = "已确认的融合摘要"
    monkeypatch.setattr(ctx, "_openings", AsyncMock(return_value={root: (opening, "merge")}))
    figure = Instruction("只解释图示", "示意", readings="当前读数")
    ref = Reference("选中的卡", ("a",), "材料", Grant(None, "r", "", {"a": "v"}))
    mandatory = sum(ctx.cost_text(role, text) for role, text in (
        ("user", prompt), ("system", opening), ("system", figure.text),
        ("user", figure.readings), ("system", ref.text)))
    kwargs = dict(reference=ref, instruction=figure, study=StudyChoice())
    ctx.config = ContextWindowConfig(10, mandatory - 1)
    short = await ctx.plan(root, prompt, **kwargs)
    assert short.missing == 1 and not short.study.text and not any(short.recent)
    study.select.assert_not_awaited()
    ctx.config = ContextWindowConfig(10, 900)
    count = Mock(wraps=ctx.instruction_cost)
    monkeypatch.setattr(ctx, "instruction_cost", count)
    plan = await ctx.plan(root, prompt, **kwargs)
    study.select.assert_awaited_once()
    assert study.select.await_args.args[-1] == 150
    assert plan.study.text and plan.spare == 900 - mandatory - ctx.cost_text("system", plan.study.text) - sum(
        ctx.cost(m) for m in plan.recent[0])
    print(make.__name__, "单次计划的图示成本核算", count.call_count)
    assert count.call_count == 1


async def test_native_cached_positions_stay_with_task_and_source(db, root):
    answer = await exchange(db, root, "条件", "必须使用 750 mm。" + "远处的背景。" * 350)
    await exchange(db, root, "接下来", "继续计算。")
    ctx = local(db, 310)
    old = await ctx.plan(root, "继续计算")
    again = await ctx.plan(root, "继续计算")
    history = await ctx.plan(root, "最初的条件")
    assert old.audit["task"] == "continue" and history.audit["task"] == "history"
    assert old.audit["localMisses"] and again.audit["localHits"]
    assert history.audit["localMisses"] and not history.audit["localHits"]
    assert "750 mm" in old.notes[0] and "750 mm" in history.notes[0]
    blocked = await ctx.plan(root, "继续计算", restrictions=Restrictions((answer.id,)))
    assert not blocked.audit["localHits"] and not any(blocked.notes)
    assert all(row.get("messageId") != answer.id for row in blocked.audit["items"])


async def test_only_eligible_local_turns_reach_study_selection(db, root):
    anchor = await exchange(db, root, "共同问题", "祖先条件")
    child = await branch(db, None, root, anchor, "分支")
    hidden = await exchange(db, child.id, "排除问题", "排除回答")
    await exchange(db, child.id, "本支提问", "本支回答")
    await exchange(db, child.id, "之后提问", "之后回答")
    ctx = local(db)
    ctx.study.select = AsyncMock(return_value=Material())
    choice = StudyChoice(omitted=(8,))
    options = dict(before=5, study=choice, restrictions=Restrictions((hidden.id,)))
    await ctx.plan(child.id, "继续求解", **options)
    node, messages, _, selected, *_ = ctx.study.select.await_args.args
    assert node.id == child.id and selected == choice
    assert [m.content for m in messages] == ["本支提问", "本支回答"]
    tasks = {"换个话题": "new", "第 8 轮是什么": "missing", "第八轮是什么": "missing",
             "逐字引用": "literal", "解释源代码": "code"}
    for question, task in tasks.items():
        plan = await ctx.plan(child.id, question, **options)
        assert plan.audit["task"] == task
    ctx.study.select.assert_awaited_once()


def test_named_turn_uses_the_same_number_as_a_practice_question():
    for n, name in ((1, "一"), (10, "十"), (12, "十二"), (20, "二十"), (99, "九十九")):
        assert ordinal(name) == ordinal(str(n)) == n
        assert task_kind(f"第{name}轮") == "resume"
        assert task_kind(f"第{name}题") == "continue"
    assert task_kind("第十十轮") == "continue"


async def test_named_turn_stays_local_and_honors_exclusions(db, root):
    anchor = await exchange(db, root, "共同起点", "只到这里")
    child = await branch(db, None, root, anchor, "当前分支")
    other = await branch(db, None, root, anchor, "其他分支")
    for i in range(1, 13):
        await exchange(db, other.id, f"旁支问题 {i}", f"旁支结果 {i}")
    ctx = local(db)
    for i in range(1, 12):
        await exchange(db, child.id, f"换个话题，命题 {i}", f"本支结果 {i}")
    for n, name in ((1, "一"), (8, "八"), (10, "十"), (11, "十一")):
        decimal = await ctx.plan(child.id, f"第 {n} 轮是什么")
        chinese = await ctx.plan(child.id, f"第{name}轮是什么")
        assert chinese.audit["task"] == decimal.audit["task"] == "resume"
        assert chinese.audit["items"] == decimal.audit["items"]
        assert [m.content for group in chinese.recent for m in group] == [f"换个话题，命题 {n}", f"本支结果 {n}"]
        omitted = Restrictions((decimal.recent[-1][-1].id, anchor.id))
        restricted = await ctx.plan(child.id, f"第{name}轮是什么", restrictions=omitted)
        assert restricted.audit["task"] == "missing" and not any(restricted.recent)
    for term in ("第十二轮", "第二十轮", "第九十九轮"):
        missing = await ctx.plan(child.id, term)
        assert missing.audit["task"] == "missing" and not missing.audit["items"]
