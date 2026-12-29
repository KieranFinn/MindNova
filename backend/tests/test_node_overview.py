"""回访、长对话、来源不足和老版本读取都不能悄悄改写研究目的。"""
from dataclasses import asdict, replace
import json

from domain.node_basis import Basis
from services.basis_prompt import ReviewPrompt
from services.node_feedback import _brief
from tests.test_node_basis import plan, turn
from tests.test_study_evidence import attempt


def test_short_compound_question_keeps_both_sides_when_goal_omitted():
    q = "同一棵树的影子为什么早上长，中午短？"
    state = turn(0,q=q,a="树高一定时，太阳高度角越大，影子越短。").advance(
        {"summary":{"known":"太阳高度角越大，影子越短。"}, "topic":q})
    assert state.overview.goal == q[:-1] and "中午短" in state.summary
    assert not ReviewPrompt(turn(0,q=q),4096).options(joint=True)["goalNeeded"]


def test_incremental_overview_freezes_original_and_resolves_an_explicit_unknown():
    initial = "我想弄清秋千摆动快慢的决定因素。先说重量会改变周期吗？"
    answer = "在小角度下，重量不改变理想单摆的周期。"
    state = turn(0, q=initial, a=answer).advance(plan("重量影响周期吗？", summary={
        "goal":"秋千摆动快慢的决定因素", "known":answer, "open":"空气阻力有多大？"}))
    assert state.overview.goal == "秋千摆动快慢的决定因素" and not state.overview.open
    second = turn(1, state, q="那么，摆长有什么影响？", a="小角度下摆长越长，周期越大。")
    prompt = json.loads(ReviewPrompt(second, 4096).request()["user"])
    assert prompt["上次脉络"] == asdict(state.overview) and "进展" not in prompt
    state = second.advance(plan("摆长呢？", summary={
        "goal":"改为研究摆长", "shift":"摆长", "known":"小角度下摆长越长，周期越大。"}))
    q = "那振幅呢？大角度摆动时规律是否仍然成立，先留到以后再研究。"
    fact = "小角度下，周期主要取决于摆长和重力加速度。"
    state = turn(2, state, q, fact).advance(plan("振幅呢？", 1, summary={
        "goal":"振幅", "shift":"振幅", "known":"摆长不影响周期", "open":"大角度摆动时规律是否仍然成立"}))
    assert state.initial == initial and state.overview.goal == "秋千摆动快慢的决定因素"
    assert "从重量转向摆长和振幅" in state.summary and fact in state.summary
    assert "大角度摆动时规律是否仍然成立" in state.overview.open and "摆长不影响" not in state.summary
    example = turn(3, state, "换个例子说明。", "想象游乐园的秋千。")
    review = example.advance(plan("举例", 3, summary={"goal":"游乐园", "known":"想象游乐园的秋千。"}))
    assert review.summary == state.summary and len(review.summary) <= 150
    assert example.fields()["进展"] == state.summary
    last = turn(4, review, "回到刚才的大角度，规律是否还成立？", "大角度时周期也会随振幅改变。")
    solved = last.advance(plan("大角度时呢？", 3, summary={
        "open":state.overview.open, "known":"大角度时周期也会随振幅改变。"}))
    assert not solved.overview.open and "也会随振幅改变" in solved.summary
    assert Basis.decode(asdict(solved)) == solved


def test_purpose_outlasts_the_five_recent_questions_and_preserves_pending_work():
    first = "我想理解幼苗生长的限制因素。先看光照。"
    long_answer = "缺光时需要光照。" * 20 + "低温是否改变趋势仍需确认。" + "保持土壤湿度稳定。" * 20
    state = turn(0, q=first, a=long_answer).advance(plan("光照？", summary={
        "goal":"幼苗生长的限制因素", "known":"缺光时需要光照。", "open":"低温是否改变趋势"}))
    for i, subject in enumerate(("水分","养分","密度","风力","移栽","病虫害","土壤酸碱度"), 1):
        question = f"那{subject}呢？"
        answer = f"考察{subject}时需要让实验条件保持一致，以便在相同背景下比较各组的生长差别。"
        state = turn(i, state, question, answer).advance(plan(question, summary={
            "goal":subject, "shift":subject, "known":answer, "open":"未知的天气假设"}))
        assert state.initial == first and state.overview.goal == "幼苗生长的限制因素"
        assert state.overview.open == "低温是否改变趋势"
        assert len(state.summary) <= 150 and "低温是否改变趋势" in state.summary and "天气" not in state.summary
        assert Basis.decode(asdict(state)) == state
    assert len(state.topics) == 5 and "q0" not in {t.id for t in state.topics}
    assert state.overview.shift.startswith("光照、") and state.overview.shift.endswith("土壤酸碱度")


def test_legacy_single_paragraph_upgrades_only_on_next_review():
    raw = asdict(turn(0, q="我想理解影子边界。", a="光源越大半影越宽。").advance(plan()))
    del raw["overview"]
    raw["summary"] = "光源越大半影越宽。"
    note = Basis.decode(raw)
    assert note.summary == raw["summary"] and not note.overview.goal
    next_one = turn(1, note, "换个例子说明。", "使用灯箱。").advance(plan("举例", 1, summary={}))
    assert next_one.overview.goal == "影子边界" and note.summary in next_one.summary


def test_changes_are_per_source_even_when_the_concept_names_are_identical():
    old = attempt(1)
    new = replace(attempt(2, True), message_id="different")
    same = attempt(3, True)
    signals = _brief([old, new, same, same], 1)
    assert len(signals) == 2 and signals[0].concept == signals[1].concept
    assert signals[0].change == "新增1次作答，此前本题有偏差，待核对"
    assert signals[1].change == "新增1次作答" and "单题" in signals[1].observation
