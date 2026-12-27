"""压力档案的输入必须可重建，超资源硬失败，既有 100 毫秒门槛不能被均值冲掉。"""

import json

import pytest

from testing.runner import stress
from testing.runner.stress_fixture import sample
from testing.runner.stress_resources import process_usage, summary


@pytest.mark.parametrize("name,size,depth", [("small", 20, 3), ("medium", 200, 10), ("large", 1000, 50)])
def test_stress_shape_is_seeded_and_bounded(name, size, depth):
    fixture = sample(name, 73)
    assert fixture == sample(name, 73) and fixture != sample(name, 74)
    assert len(fixture) == size and max(node.depth for node in fixture) == depth
    assert all(node.parent is None or node.parent < index for index, node in enumerate(fixture))
    if name == "small":
        assert all(2 <= item.rounds <= 4 for item in fixture)
    elif name == "medium":
        assert all(item.rounds == 4 for item in fixture)
    else:
        assert sum(node.rounds + 1 for node in fixture) == 10_000 and fixture[0].rounds >= 50
    options = stress.plan(str(size))
    assert options["size"] == name and len(options["instances"]) == 3
    assert options["budget"]["externalCalls"] == 0 and 0 < options["budget"]["maxRssMiB"] < 4096


def test_stress_does_not_accept_unbounded_sizes_or_an_unrepeatable_single_try():
    for kwargs in ({"size": "huge"}, {"times": 1}, {"times": 40}, {"max_seconds": 0}, {"seed": -1}):
        with pytest.raises(ValueError):
            stress.plan(**kwargs)


def test_statistics_and_resource_accounting_only_include_worker_tree():
    assert summary(list(range(1, 21))) == {"count": 20, "p50": 10.5, "p95": 19, "max": 20}
    sample = "100 1 400 00:00.11\n101 100 300 00:00.22\n102 101 200 00:00.33\n103 10 9999 00:55.10"
    usage = process_usage(sample, 100)
    assert usage["cpuMs"] == 660 and usage["rssKiB"] == 900 and usage["processes"] == 3


def test_historical_budget_is_strict_and_relative_threshold_needs_enough_observations():
    assert not stress.thresholds({"baselineLayoutMs": 99, "baselineSwitchMs": 99.99})
    assert len(stress.thresholds({"baselineLayoutMs": 100, "baselineSwitchMs": 120})) == 2
    assert not stress.regressed(160, [100] * 4)
    assert not stress.regressed(130, [100] * 5)
    assert not stress.regressed(1150, [1000] * 5)
    assert stress.regressed(170, [100] * 5)


def _report(times, duration, browser="chromium"):
    return {
        "overall": "passed", "runId": "example", "environment": {"browser": browser},
        "plan": {"suite": "stress", "seed": 73, "size": "small", "times": times, "mode": "fake",
                 "generator": stress.VERSION, "build": "vite production", "fakeChunkDelayMs": 5, "concurrency": [], "recordVideo": True},
        "performance": {"device": {"os": "darwin", "cpu": "M4", "ramMiB": 16384, "cores": 10,
                                   "shell": "Chromium", "node": "25", "python": "3.14"}},
        "cases": [{"attempt": f"a{i + 1}", "status": "passed",
                   "metrics": {"switchMs": [duration] * 20, "firstDeltaMs": 50}} for i in range(times)],
    }


def test_timing_comparison_does_not_count_repeated_clicks_as_independent_observations():
    current = _report(3, 180)
    assert stress.compare(current, _report(4, 100))["status"] == "insufficient_samples"
    assert stress.compare(current, _report(5, 100, "webkit"))["status"] == "no_comparable_baseline"
    assert stress.compare(current, _report(5, 100))["regressions"] == ["switchMs"]
    assert stress.compare(current, _report(5, 137))["regressions"] == []


def test_comparison_cannot_turn_a_partial_or_corrupt_baseline_into_improvement():
    current = _report(3, 10)
    for value in ([], [None], ["1000"], False, -1, float("nan"), float("inf")):
        previous = _report(5, 1000)
        previous["cases"][0]["metrics"]["switchMs"] = value
        assert stress.compare(current, previous)["status"] == "incomplete"
    previous = _report(5, 1000)
    previous["cases"][4]["attempt"] = "a1"
    assert stress.compare(current, previous)["status"] == "incomplete"
    previous = _report(5, 1000)
    del previous["cases"][0]["metrics"]["switchMs"]
    assert stress.compare(current, previous)["status"] == "incomplete"
    del previous["performance"]["device"]
    assert stress.compare(current, previous)["status"] == "incomplete"


def test_guard_process_keeps_cpu_of_finished_children_and_ignores_unrelated_processes():
    cpu = {}
    process_usage("101 1 1024 00:00.01\n102 101 2048 00:01.32", 101, cpu)
    actual = process_usage("101 1 4096 00:00.09\n105 1 10000 00:12.11", 101, cpu)
    assert actual == {"cpuMs": 1410, "rssKiB": 4096, "processes": 1}


def test_budget_failure_preserves_prefix_and_reproduction_ignores_paths(root, monkeypatch):
    prepared = []
    def fail_limit(box, config, deadline):
        prepared.append((box, config))
        return {"limit": "模拟内存超限", "metrics": {"peakRssMiB": 5000}}

    monkeypatch.setattr(stress, "watch", fail_limit)
    monkeypatch.setattr(stress, "device", lambda: {})
    monkeypatch.setattr(stress.planning, "missing_tools", lambda browser: [])
    first = stress.run(stress.plan(), root)
    assert first["overall"] == "failed" and first["scenarios"]["unverified"] == 2
    assert first["failures"][0]["actionId"] == "build"
    folder = root / first["runId"]
    assert json.loads((folder / "repro.json").read_text())["prefix"] == ["build"]
    first["failures"][0]["rerun"] = "not-a-command"
    first["cases"][0]["evidence"] = "outside"
    file = folder / "report.json"
    file.write_text(json.dumps(first))
    again = stress.reproduce(first["runId"], root)
    assert again["comparison"]["status"] == "matched"
    assert prepared[0][0].folder != prepared[1][0].folder
    first["plan"]["mode"] = "live"
    file.write_text(json.dumps(first))
    with pytest.raises(ValueError):
        stress.reproduce(first["runId"], root)
    with pytest.raises(ValueError):
        stress.reproduce("../test", root)
    assert len(prepared) == 2


def test_stress_rejects_tampered_worker_limits_before_start(root):
    options = stress.plan()
    options["budget"]["maxRssMiB"] = 50000
    with pytest.raises(ValueError):
        stress.run(options, root)
