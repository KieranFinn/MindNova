"""随机探索的输入、依赖缩减、签名与复现都不应依赖运行时的 UUID 和机器时钟。"""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from testing.runner import executor, explore
from testing.runner.case import read_case
from testing.runner.explore_gen import generate
from testing.runner.explore_reduce import minimize, signature


@pytest.mark.parametrize("platform", ["api", "browser"])
def test_seed_produces_registered_legal_cases_and_bounded_actions(tmp_path, platform):
    examples = []
    for seed, size in ((1, 12), (73, 50), (271828, 50), (3, 400)):
        data = generate(seed, size, platform, .12, 900)
        assert data == generate(seed, size, platform, .12, 900)
        case = data["case"]
        path = tmp_path / f"sample-{seed}.json"
        path.write_text(json.dumps(case), encoding="utf-8")
        assert read_case(path)["steps"] == case["steps"]
        assert 1 <= len(case["steps"]) <= size
        assert case["limits"]["maxExternalCalls"] == 0 and case["limits"]["maxLogicalCalls"] <= 30
        assert len(data["schedule"]) == len(case["steps"])
        assert data["choices"] and data["generator"]
        types = [step["type"] for step in case["steps"]]
        assert types[-1] == "test.checkpoint" and types.count("storage.verifySnapshot") == 1
        if size >= 50:
            assert {"capsule.return", "abstract.apply", "test.concurrent", "chat.stop", "chat.retry", "node.delete"} <= set(types)
            assert {"storage.upgradeTwice", "branch.create", "test.reached", "storage.backup", "storage.restore"} <= set(types)
            assert types.count("region.create") >= 2
        examples.append(data)
    assert examples[1]["choices"] != examples[2]["choices"]


@pytest.mark.parametrize("args", [(-1,), (2, 11), (1, 401), (1, 20, "live"), (1, 18, "api", 1.1), (True,)])
def test_reject_unsafe_parameters_without_starting(args):
    with pytest.raises(ValueError):
        explore.plan(*args)


def failure(action="A3", path="nodes.node.z.title", **changes):
    return {"actionId": action, "type": "node.rename", "checkId": "db.state", "layer": "business",
            "path": path, "expected": "'新标题'", "actual": "'旧标题'", **changes}


def test_signature_keeps_logical_object_layer_error_and_mismatch_kind():
    base = signature(failure())
    assert base == signature(failure(action="A57", actual="'不同值'"))
    assert base != signature(failure(path="nodes.node.other.title"))
    assert base != signature(failure(layer="driver"))
    assert base != signature(failure(actual="None"))
    assert base != signature(failure(checkId="history.raw"))
    assert base != signature(failure(errorCode="different"))


def test_minimizer_only_accepts_same_failure_and_keeps_dependencies():
    steps = [
        {"id": "A1", "type": "region.create", "input": {"name": "可缩短的冗长标题"}, "bind": {"node.z": "result.rootNodeId"}},
        {"id": "A2", "type": "region.create", "input": {"name": "无关"}},
        {"id": "A3", "type": "node.rename", "target": {"$ref": "node.z"}, "input": {"title": "新标题"}},
        {"id": "A4", "type": "test.checkpoint"},
    ]
    tried = []

    def replay(candidate):
        ids = [step["id"] for step in candidate]
        assert "A1" in ids and "A3" in ids and "A4" not in ids
        tried.append(ids)
        return failure() if candidate[0]["input"]["name"].startswith("可") else failure(checkId="wrong")

    reduced = minimize(steps, failure(), replay, max_tries=16)
    assert [step["id"] for step in reduced["steps"]] == ["A1", "A3"]
    assert reduced["steps"][0]["input"]["name"] == "可"
    assert len(tried) <= 16 and steps[0]["input"]["name"] == "可缩短的冗长标题"


def test_flaky_first_failure_is_not_relabelled_as_passed():
    moments = iter([None, failure(), None])
    reduced = minimize([{"type": "node.rename", "id": "A3"}], failure(), lambda _: next(moments))
    assert reduced["status"] == "flaky" and reduced["matches"] == 1 and reduced["repeats"] == 3


@pytest.mark.parametrize("seconds,expected", [(900, [600000, 200000]), (470, [440000, 40000])])
def test_reduction_shares_both_countdowns(root, monkeypatch, seconds, expected):
    clock = 0
    monkeypatch.setattr(explore, "time", SimpleNamespace(monotonic=lambda: clock))
    options = explore.plan(73, 28, max_seconds=seconds)
    record = explore._record(generate(73, 28, "api", .12, seconds), options)
    session = explore.Session(options, root, record)
    session.attempts.append({"attempt": "a1"})
    clock += 30
    limits = []

    def replay(case, *_args):
        nonlocal clock
        limits.append(case["limits"]["wallMs"])
        clock += min(400, limits[-1] // 1000)
        return {"actions": [], "model": {"logicalCalls": 0}, "status": "passed", "failure": None,
                "durationMs": 0, "evidence": str(session.folder / "evidence")}

    monkeypatch.setattr(executor, "run_case", replay)
    session.shrink({"failure": failure(record["case"]["steps"][0]["id"])})
    assert limits == expected
    assert record["reduction"]["status"] == "budget"


def test_walk_persists_replayable_schedule_and_restores_exact_snapshot(root):
    result = explore.run(explore.plan(73, 36, "api"), root)
    assert result["overall"] == "passed", result["failures"]
    folder = root / result["runId"]
    assert result["model"]["externalCalls"] == 0
    record = json.loads((folder / "repro.json").read_text(encoding="utf-8"))
    assert record["seed"] == 73 and record["schedule"] and record["registry"] and record["case"]["steps"]
    assert record["case"] == record["original"]
    replay = explore.reproduce(result["runId"], root)
    assert replay["overall"] == "passed", replay["failures"]
    assert replay["runId"] != result["runId"]
    assert replay["cases"][0]["digest"] == result["cases"][0]["digest"]


def test_repro_refuses_paths_outside_owned_run(root):
    with pytest.raises(ValueError):
        explore.reproduce("../elsewhere", root)


@pytest.mark.parametrize("seed, damage, check", [
    (73, "drop_branch_step", "history.raw"),
    (271828, "lose_anchor", "db.state"),
])
def test_two_real_failures_are_shrunk_and_only_reproduced_by_the_matching_bug(root, monkeypatch, seed, damage, check):
    execute = executor.run_case

    def damaged(*args, **options):
        return execute(*args, **options, load=(f"testing.tests.sabotage:{damage}",))

    with monkeypatch.context() as patch:
        patch.setattr(executor, "run_case", damaged)
        broken = explore.run(explore.plan(seed, 28), root)
        assert broken["overall"] == "failed" and broken["failures"][0]["checkId"] == check
        folder = root / broken["runId"]
        record = json.loads((folder / "repro.json").read_text())
        assert record["failure"]["eventSeq"] > 0
        reduced = record["reduction"]
        assert reduced["status"] == "reduced" and reduced["matches"] == reduced["repeats"] == 3
        assert 1 < len(record["case"]["steps"]) < record["failure"]["index"]
        assert [tick["action"] for tick in record["schedule"]] == [step["id"] for step in record["case"]["steps"]]
        assert len(record["originalSchedule"]) == len(record["original"]["steps"])
        assert len(record["attempts"]) <= 21 and broken["model"]["logicalCalls"] <= 30
        assert all(step["status"] == "skipped" for step in record["actions"][record["failure"]["index"]:])
        diff = Path(broken["failures"][0]["evidenceRoot"]) / "failure" / "change.json"
        assert "nodes" in json.loads(diff.read_text())["delta"]
        repeated = explore.reproduce(broken["runId"], root)
        assert repeated["comparison"]["status"] == "matched"
    fixed = explore.reproduce(broken["runId"], root)
    assert fixed["overall"] == "passed" and fixed["comparison"]["status"] == "not_reproduced"
    assert record == json.loads((folder / "repro.json").read_text())


def test_barriers_and_backup_dependencies_are_not_split():
    steps = generate(73, 32, "api", 0, 900)["case"]["steps"]
    reached = next(step["id"] for step in steps if step["type"] == "test.reached")
    stop = next(step["id"] for step in steps if step["type"] == "chat.stop")
    required = {"test.fault", "chat.start", "test.reached", "test.concurrent", "chat.stop"}

    def replay(candidate):
        assert required <= {step["type"] for step in candidate}
        assert not any(step["type"] == "chat.retry" for step in candidate)
        return failure(stop)

    reduced = minimize(steps, failure(stop), replay)
    assert reached in reduced["depends"][stop]
    verify = next(step["id"] for step in steps if step["type"] == "storage.verifySnapshot")
    reduced = minimize(steps, failure(verify), lambda candidate: failure(verify))
    assert {"storage.backup", "storage.restore"} <= {step["type"] for step in reduced["steps"]}


def test_repro_requires_consistent_schedule_and_compatible_generator(root):
    options = explore.plan(74, 30)
    record = explore._record(generate(74, 30, "api", .12, 900), options)
    folder = root / "random"
    folder.mkdir(parents=True)
    for changes in ({"generator": "unknown"}, {"schedule": []}, {"app": None}, {"failure": {"signature": ["only one field"]}}):
        (folder / "repro.json").write_text(json.dumps({**record, **changes}))
        with pytest.raises(ValueError):
            explore.reproduce("random", root)
