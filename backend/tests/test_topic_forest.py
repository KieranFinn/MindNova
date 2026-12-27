"""验收 H01–04。小图枚举所有无环选法，独立核对最优值。"""
import itertools
import random

import pytest

from domain.graph_view import Parent
from domain.topic_forest import Circle, choose_parents, classify, study_order
from domain.topic_groups import agglomerate, validate_groups
from domain.graph_view import TopicGroup


def edge(a, b, score):
    return Parent(a + b, a, b, score, True)


def test_h01_indirect_and_fixed():
    all_edges = [("ab", "a", "b"), ("bc", "b", "c"), ("ac", "a", "c")]
    choices = classify({"a", "b", "c"}, all_edges, {"ac": .8, "bc": .7})
    scores = {item.id: item.score for item in choices}
    assert scores == pytest.approx({"ab": 1, "bc": .94, "ac": .66})
    assert [item.id for item in choose_parents("abc", choices)] == ["ab", "bc"]
    assert [item.id for item in choose_parents("abc", choices, pinned={"c": "a"})] == ["ab", "ac"]
    assert [item.id for item in choose_parents("abc", choices, pinned={"c": None})] == ["ab"]
    assert next(item for item in choices if item.id == "ac").direct is False


def test_h02_contraction_and_fixed_conflict():
    options = [edge("a", "b", .91), edge("b", "c", .88), edge("c", "a", .80)]
    assert [item.id for item in choose_parents("abc", options)] == ["ab", "bc"]
    with pytest.raises(Circle) as error:
        choose_parents("abc", options, pinned={"b": "a", "c": "b", "a": "c"})
    assert error.value.path == ["a", "b", "c", "a"]
    with pytest.raises(Circle):
        classify(set("abc"), [(item.id, item.parent, item.child) for item in options])


def test_h03_ties_and_isolates():
    choices = [edge("a", "b", .65), edge("d", "c", .2), edge("b", "e", .75), edge("a", "e", .75)]
    for order in itertools.permutations(choices):
        assert choose_parents("abcdefg", order) == [choices[3]]
        assert choose_parents("abcdefg", order, previous={"be"}) == [choices[2]]
    with pytest.raises(ValueError):
        choose_parents("abcdefg", choices, pinned={"e": "g"})
    assert choose_parents("abc", choices[:1], pinned={"b": "a"}) == choices[:1]


def _valid(choice):
    parents = {e.child: e.parent for e in choice if e}
    for key in parents:
        visited = set()
        while key in parents:
            if key in visited:
                return False
            visited.add(key)
            key = parents[key]
    return True


def test_global_optimum_random_with_nested_cycles():
    rng = random.Random(3521)
    for _ in range(80):
        keys = "abcde"
        options = [edge(a, b, rng.randint(40, 100) / 100) for a in keys for b in keys if a != b and rng.random() < .7]
        picked = choose_parents(keys, options)
        menus = [[None, *(e for e in options if e.child == node and e.score > .65)] for node in keys]
        best = max(sum(e.score - .65 for e in choice if e) for choice in itertools.product(*menus) if _valid(choice))
        assert _valid(picked)
        assert sum(e.score - .65 for e in picked) == pytest.approx(best)
        assert choose_parents(keys[::-1], options[::-1]) == picked


def test_study_uses_a_stable_topological_order_and_reports_cycles():
    assert study_order("dcba", [("b", "a"), ("a", "c")]) == ["b", "a", "c", "d"]
    with pytest.raises(Circle) as error:
        study_order("abcd", [("d", "c"), ("b", "a"), ("a", "c"), ("c", "b")])
    assert error.value.path == ["a", "c", "b", "a"]


def test_h04_weighted_averages_unknown_pairs():
    values = {("a", "b"): .12, ("a", "c"): .31, ("b", "c"): .33}
    before = values.copy()
    broad = agglomerate("cba", values, .35)
    assert broad.clusters == [("a", "b", "c")]
    assert [s.distance for s in broad.steps] == pytest.approx([.12, .32])
    assert agglomerate("abc", values, .30).clusters == [("a", "b"), ("c",)]
    assert values == before
    del values["a", "c"]
    incomplete = agglomerate("abc", values, .35)
    assert incomplete.clusters == [("a", "b"), ("c",)]
    assert incomplete.missing == 1


def test_nested_groups_cannot_duplicate_a_leaf_or_loop():
    ok = [TopicGroup("1", "两种方法", ["a", "b"]), TopicGroup("2", "完整过程", ["1", "c"])]
    validate_groups(ok, set("abc"))
    for bad in [
        [*ok, TopicGroup("3", "重复了", ["a", "b"])],
        [TopicGroup("1", "小组", ["2", "a"]), TopicGroup("2", "大组", ["1", "b"])],
        [TopicGroup("1", "越界", ["a", "other"])],
        [TopicGroup("1", "自己", ["1", "a"])],
        [TopicGroup("1", "同名", ["a", "a"])],
        [TopicGroup("a", "冲突", ["b", "c"])],
    ]:
        with pytest.raises(ValueError):
            validate_groups(bad, set("abc"))
