"""案例真的跑得起来，换一个库结果一样；把应用弄坏，当场就报出来。"""

import pytest

from testing.oracles.compare import differences
from testing.runner.case import all_cases, read_case
from testing.runner.executor import run_case

BRANCH = "CORE-BRANCH-001"


def run(root, name=BRANCH, attempt="a1", *load):
    return run_case(read_case(all_cases()[name]), "api", root, "t", attempt, load=tuple(f"testing.tests.sabotage:{item}" for item in load))


def test_two_fresh_databases_end_up_the_same(root):
    one, two = run(root), run(root, attempt="a2")
    assert [result["status"] for result in (one, two)] == ["passed", "passed"], (one["failure"], two["failure"])
    assert differences("again", one["final"], two["final"]) == []
    assert one["model"]["logicalCalls"] == 3
    skipped = [action["id"] for action in one["actions"] if action["status"] == "not_applicable"]
    assert skipped == ["A04", "A06"]  # 切换节点只有界面上才有，不能算通过


@pytest.mark.parametrize("damage, action, check", [
    ("drop_branch_step", "A03", "history.raw"),
    ("lose_anchor", "A03", "db.state"),
    ("ask_twice", "A02", "db.state"),
    ("see_everything", "A07", "context.exact"),
    ("pay_in_silence", "A03", "model.calls"),
    ("phone_home", "A03", "network"),
])
def test_damage_is_caught_at_the_first_wrong_step(root, damage, action, check):
    result = run(root, BRANCH, "a1", damage)
    assert result["status"] == "failed"
    failure = result["failure"]
    checks = {text.split("]")[0].strip("[") for text in failure["all"]}
    assert failure["actionId"] == action and check in checks, failure
    assert [item["status"] for item in result["actions"] if item["id"] > action] == ["skipped"] * (8 - int(action[1:]))
    assert failure["evidence"]
