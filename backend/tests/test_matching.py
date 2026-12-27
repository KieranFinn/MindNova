"""R08 五维权重、证据和跨渠道召回，不访问网络或用户数据。"""

from math import nan
from random import Random

import pytest

from domain.matching import compare_vectors, concept_idf, match_score, weighted_jaccard
from domain.match_ranking import candidates, reciprocal_rank


def test_R08_general_and_analogy_reverse_order_and_missing_topic_is_not_low_topic():
    newton = match_score(.95, .85, .72, .96, .88)
    slope = match_score(.15, .10, .94, .75, .67)
    assert (newton.s, newton.s_topic, newton.x) == pytest.approx((.865, .906, .036))
    assert (slope.s, slope.s_topic, slope.x) == pytest.approx((.534, .239, .799))
    assert newton.coverage_weight == slope.topic_weight == 1
    assert newton.dimensions == {"T": .95, "C": .85, "M": .72, "Q": .96, "K": .88}
    scores = {("A", "B"): newton, ("A", "C"): slope}
    assert [picked.pair for picked in candidates(scores.items(), {}, "general")] == [("A", "B"), ("A", "C")]
    assert [picked.pair for picked in candidates(scores.items(), {}, "analogy")] == [("A", "C"), ("A", "B")]
    missing = match_score(None, .1, .94, .75, .67)
    assert missing.x is None and missing.s_topic is None and missing.s == pytest.approx(.4965 / .75)
    assert [picked.pair for picked in candidates([(("A", "C"), missing)], {}, "analogy")] == []


def test_score_gates_and_renormalization_include_true_zero_but_not_missing():
    assert match_score(1, 1, None, None, None).s is None
    assert match_score(1, 0, None, None, None).s_topic == pytest.approx(.5 / .8)
    assert match_score(1, None, 0, None, None).s == .5
    assert match_score(None, None, None, None, None).coverage_weight == 0
    for value in (1.1, -1, nan, True):
        with pytest.raises(ValueError):
            match_score(value, .5, .5, .5, .5)


def test_concepts_use_document_frequency_and_complete_entries():
    weights = concept_idf([{"gradient", "loss"}, {"gradient", "loss curve"}, {"gradient"}])
    assert weights["loss"] == weights["loss curve"] > weights["gradient"] == 1
    assert weighted_jaccard({"loss"}, {"loss curve"}, weights) == 0
    assert weighted_jaccard(set(), set(), weights) is None
    assert weighted_jaccard({"gradient"}, {"gradient", "loss"}, weights) == pytest.approx(1 / (1 + weights["loss"]))


def test_symmetric_best_averages_or_independent_turns():
    left = [("q1", (1., 0.)), ("q1", (0., 1.)), ("q2", (-1., 0.))]
    right = [("q3", (1., 0.)), ("q4", (0., 1.))]
    assert compare_vectors(left, right).score == pytest.approx((2 / 3 + 1) / 2)
    assert compare_vectors(right, left).score == compare_vectors(left, right).score
    assert compare_vectors(left, right, independent=True).score == pytest.approx(.8)
    left[1] = ("q2", (0., 1.))
    assert compare_vectors(left, right, independent=True).score == 1
    assert compare_vectors(left, []).score is None
    assert compare_vectors(left[-1:], right[:1]).score == 0
    with pytest.raises(ValueError):
        compare_vectors([("a", (1.,))], right)


def test_capped_union_with_analogy_and_cross_reservations_is_stable():
    # 每个端点都有足够多的竞争者，避免对称并集把所有条目又补回来。
    labels = [str(i).zfill(2) for i in range(18)]
    rows = [
        ((a, b), match_score(.97, .95, .91, .96, .94))
        for i, a in enumerate(labels) for b in labels[i + 1:]
    ]
    rows[-1] = (rows[-1][0], match_score(.05, .05, .99, .2, .3))
    rows[-2] = (rows[-2][0], match_score(.4, .2, .41, .3, .2, cross=.99))
    expected = candidates(rows, {}, "general")
    assert {rows[-1][0], rows[-2][0]} <= {item.pair for item in expected}
    assert len(expected) <= len(labels) * 8
    Random(42).shuffle(rows)
    assert candidates(rows, {}, "general") == expected


def test_two_independent_retrieval_lists_are_fused_before_the_cap():
    terms = {("a", "b"): .9, ("a", "c"): .8}
    vectors = {("a", "d"): .95, ("a", "c"): .92}
    fused = reciprocal_rank(terms, vectors)
    assert fused["a", "c"] == pytest.approx(2 / 61)  # 从 c 看，两条渠道都排第一
    assert fused["a", "c"] > fused["a", "d"] == fused["a", "b"]
