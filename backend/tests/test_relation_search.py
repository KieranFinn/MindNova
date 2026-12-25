"""寻找联系的算法：原话怎么切、怎么配对、怎么算分。和一份什么都不省的笨办法逐项对照。"""

import random
from datetime import datetime
from itertools import combinations
from math import log, sqrt

import pytest

from domain.evidence import MAX_FRAGMENT, Fragment, completed_turns, content_revision, flatten, fragments_of
from domain.message import OFFLINE_NOTE, Message
from domain.relation_search import NEIGHBOURS, RelationIndex, Stopped

AT = datetime(2026, 1, 1)


def say(seq: int, role: str, text: str, request: str | None = None, status: str = "completed", node: str = "n") -> Message:
    return Message(f"{node}{seq}", node, role, text, AT, seq=seq, status=status, request_id=request)  # type: ignore[arg-type]


def piece(node: str, terms: str, turn: int = 1, at: int = 0) -> Fragment:
    return Fragment(node, f"{node}{turn}", f"{node}{turn}", turn, at, at + 1, frozenset(terms.split()))


# ── 哪些话算数 ──

def test_only_a_question_with_its_own_completed_answer_counts():
    turns, left_out = completed_turns([
        say(4, "assistant", "答二", "二"), say(1, "user", "问一", "一"), say(3, "user", "问二", "二"),
        say(2, "assistant", "答到一半", "一", "interrupted"), say(5, "user", "问三", "三"), say(6, "assistant", "", "三", "generating"),
        say(7, "system", "提示"),
    ])
    assert [(turn.question.content, turn.answer.content) for turn in turns] == [("问二", "答二")]
    assert left_out == 2


def test_old_messages_without_request_ids_pair_only_with_their_neighbour():
    turns, left_out = completed_turns([
        say(1, "user", "问一"), say(2, "assistant", "答一"), say(3, "user", "没人答"), say(4, "user", "问二"),
        say(5, "assistant", "答二"), say(6, "assistant", "多出来的"), say(7, "user", "有编号的", "新"), say(8, "assistant", "没编号的"),
    ])
    assert [turn.answer.content for turn in turns] == ["答一", "答二"] and left_out == 2


def test_every_piece_points_back_to_the_exact_characters():
    answer = "😀 步长太大！ＡＤＡＭ 会好些。\n\n## 本节小结\n- 先热身；再衰减\n好的。\n1. Warm up slowly first. Then decay slowly"
    turns, _ = completed_turns([say(1, "user", "为什么？"), say(2, "assistant", answer)])
    pieces = [item for item in fragments_of("n", turns) if item.message_id == "n2"]
    assert [answer[item.start:item.end] for item in pieces] == [
        "😀 步长太大！", "ＡＤＡＭ 会好些。", "本节小结", "先热身；", "再衰减", "Warm up slowly first.", "Then decay slowly",
    ]
    assert "adam" in pieces[1].terms and all(item.turn_id == "n1" for item in pieces)


def test_a_very_long_sentence_is_cut_without_overlap_or_loss():
    dice = random.Random(1)
    text = "".join(dice.choice("甲乙丙丁戊己庚辛") for _ in range(MAX_FRAGMENT * 2 + 7))
    turns, _ = completed_turns([say(1, "user", text), say(2, "assistant", "好")])
    pieces = [item for item in fragments_of("n", turns) if item.message_id == "n1"]
    assert [(item.start, item.end) for item in pieces] == [(0, 400), (400, 800), (800, 807)]


def test_saying_it_ten_times_or_the_offline_demo_adds_nothing():
    repeated = "梯度噪声让损失震荡。" * 10
    note = f"离线回答：换个话题\n\n{OFFLINE_NOTE}"
    turns, _ = completed_turns([say(1, "user", repeated), say(2, "assistant", note), say(3, "user", "梯度噪声让损失震荡。"), say(4, "assistant", note)])
    pieces = fragments_of("n", turns)
    assert [(item.message_id, item.start) for item in pieces] == [("n1", 0)]


@pytest.mark.parametrize("filler", ["好", "好的。", "继续", "继续说", "谢谢你！", "这个呢？", "为什么？", "12"])
def test_small_talk_is_not_evidence(filler):
    turns, _ = completed_turns([say(1, "user", filler), say(2, "assistant", "梯度噪声让损失震荡。")])
    assert [item.message_id for item in fragments_of("n", turns)] == ["n2"]


def test_revision_follows_the_text():
    assert content_revision("甲") == content_revision("甲") != content_revision("甲 ")
    assert flatten("ＡB①") == ("ab1", [0, 1, 2])


# ── 怎么算分 ──

def test_the_worked_example_in_the_design():
    index = RelationIndex({"A": [piece("A", "stepsize oscillation")], "B": [piece("B", "oscillation noise")],
                           "C": [piece("C", "stepsize oscillation")], "D": [piece("D", "nebula")]})
    scores = {(pair.left_id, pair.right_id): pair for pair in index.related()}
    assert scores["A", "C"].score == pytest.approx(0.8, abs=1e-6) and scores["A", "C"].matches[0].score == 1
    assert scores["A", "B"].score == pytest.approx(0.270834, abs=1e-6)
    assert scores["A", "B"].matches[0].score == pytest.approx(0.338543, abs=1e-6)
    assert len(scores["A", "B"].matches) == 1 and not any("D" in key for key in scores)


def test_the_same_example_from_plain_text():
    said = {"A": "stepsize oscillation", "B": "oscillation noise", "C": "stepsize oscillation", "D": "nebula"}
    index = RelationIndex({
        key: fragments_of(key, completed_turns([say(1, "user", "继续", node=key), say(2, "assistant", text, node=key)])[0])
        for key, text in said.items()
    })
    assert [(pair.right_id, pair.matches[0].left.start, pair.matches[0].left.end) for pair in index.related("A")] == [("C", 0, 20), ("B", 0, 20)]
    assert index.shared_words(index.related("A")[1].matches[0], said["A"], said["B"]) == (["oscillation"], (9, 20), (0, 11))


def test_the_second_place_must_come_from_other_turns_on_both_sides():
    index = RelationIndex({
        "A": [piece("A", "one two"), piece("A", "red blue", 1, 5), piece("A", "red", 2)],
        "B": [piece("B", "one two"), piece("B", "red blue", 1, 5), piece("B", "red", 3)],
    })
    pair, = index.related()
    assert [(match.left.turn_id, match.right.turn_id) for match in pair.matches] == [("A1", "B1"), ("A2", "B3")]


def slow(nodes: dict[str, list[Fragment]]) -> dict[tuple[str, str], tuple[float, tuple]]:
    """照着定义一对一对地算，什么都不省。"""
    present = {key: items for key, items in nodes.items() if items}
    spread: dict[str, int] = {}
    for items in present.values():
        for term in {term for item in items for term in item.terms}:
            spread[term] = spread.get(term, 0) + 1
    weight = {term: 1 + log((len(present) + 1) / (count + 1)) for term, count in spread.items()}
    size = lambda terms: sum(weight[term] ** 2 for term in sorted(terms))  # noqa: E731
    result = {}
    for a, b in combinations(sorted(present), 2):
        found = sorted(
            (-round(size(x.terms & y.terms) / sqrt(size(x.terms) * size(y.terms)), 9), x.seq, x.start, y.seq, y.start, x, y)
            for x in present[a] for y in present[b]
            if any(len(term) > 2 for term in x.terms & y.terms) or len(x.terms & y.terms) > 1
        )
        if not found:
            continue
        first = found[0]
        rest = [item for item in found if item[5].turn_id != first[5].turn_id and item[6].turn_id != first[6].turn_id]
        places = tuple((item[5].message_id, item[5].start, item[6].message_id, item[6].start) for item in (first, *rest[:1]))
        result[a, b] = (0.8 * -first[0] + 0.2 * (-rest[0][0] if rest else 0), places)
    return result


@pytest.mark.parametrize("seed", range(12))
def test_the_fast_way_agrees_with_the_slow_way(seed):
    dice = random.Random(seed)
    words = "甲甲 乙乙 丙丙 丁丁 戊戊 己己 庚庚 辛辛 壬壬 癸癸癸 子子子 丑丑丑 寅寅寅 卯卯卯".split()
    nodes = {
        f"n{number:02}": [
            piece(f"n{number:02}", " ".join(dice.sample(words, dice.randint(1, 4))), turn, at * 10)
            for turn in range(1, dice.randint(1, 4)) for at in range(dice.randint(1, 3))
        ]
        for number in range(14)
    }
    expected = slow(nodes)
    shuffled = {key: dice.sample(nodes[key], len(nodes[key])) for key in dice.sample(sorted(nodes), len(nodes))}
    index = RelationIndex(shuffled)
    found = index.related()

    def nearest(node_id: str) -> list[tuple[str, str]]:
        keys = [key for key in expected if node_id in key]
        return sorted(keys, key=lambda key: (-round(expected[key][0], 9), key[1] if key[0] == node_id else key[0]))[:NEIGHBOURS]

    assert {(pair.left_id, pair.right_id) for pair in found} == {key for node_id in nodes for key in nearest(node_id)}
    for pair in found:
        score, places = expected[pair.left_id, pair.right_id]
        assert pair.score == pytest.approx(score, abs=1e-6)
        assert tuple((m.left.message_id, m.left.start, m.right.message_id, m.right.start) for m in pair.matches) == places
    assert [pair.score for pair in found] == sorted((pair.score for pair in found), reverse=True)
    for node_id in nodes:
        assert [(pair.left_id, pair.right_id) for pair in index.related(node_id)] == nearest(node_id)


def test_pairs_already_on_one_path_are_left_out_before_choosing():
    nodes = {key: [piece(key, "word")] for key in "ABCDEFGHIJK"}
    index = RelationIndex(nodes, apart=lambda a, b: (a, b) != ("A", "B"))
    assert [pair.right_id for pair in index.related("A")] == list("CDEFGHIJ")


def test_it_stops_as_soon_as_asked():
    index = RelationIndex({key: [piece(key, "word")] for key in "ABC"})
    with pytest.raises(Stopped):
        index.related(stop=lambda: True)


def test_sharing_one_broad_two_character_word_is_not_a_lead():
    nodes = {"A": [piece("A", "避免 数值")], "B": [piece("B", "避免 过冷")], "C": [piece("C", "数值 避免 其他")], "D": [piece("D", "学习率")], "E": [piece("E", "学习率 模型")]}
    assert {(pair.left_id, pair.right_id) for pair in RelationIndex(nodes).related()} == {("A", "C"), ("D", "E")}


# ── 怎么说明 ──

def test_the_reason_uses_whole_words_and_points_at_them():
    left, right = "可以先把学习率减半，看损失曲线。", "放心用更大的学习率，Loss 会降。"
    turns = {key: completed_turns([say(1, "user", text, node=key), say(2, "assistant", "好", node=key)])[0] for key, text in (("a", left), ("b", right))}
    index = RelationIndex({key: fragments_of(key, items) for key, items in turns.items()})
    match = index.related()[0].matches[0]
    words, span, other = index.shared_words(match, left, right)
    assert words == ["学习率"] and left[slice(*span)] == right[slice(*other)] == "学习率"
