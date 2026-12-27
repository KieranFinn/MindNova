"""评测只加载随库合成样本，验证分母、留白与固定回放。"""

import importlib.util
import json
from pathlib import Path

import pytest


@pytest.fixture(scope="module")
def evaluator():
    path = Path(__file__).parents[2] / "scripts" / "eval_matching.py"
    spec = importlib.util.spec_from_file_location("eval_matching", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_cold_and_repeated_rankings_and_request_ids_are_reproducible(evaluator):
    regions = json.loads(evaluator.SAMPLES.read_text())["regions"]
    report, requests, texts = evaluator.run(regions)
    assert report["liveCalls"] == report["replays"] == 0 and len(requests) == 7
    assert all(0 < len(json.loads(row["messages"][1]["content"])["pairs"]) <= 8 for row in requests)
    assert sum(row["pairs"] for row in report["results"]) == 142
    assert sum(row["fragments"] for row in report["results"]) == 150
    assert all(row["metrics"]["E2b"]["双侧可定位"][0] == row["metrics"]["E2b"]["双侧可定位"][1]
               for row in report["results"])
    assert report["results"][-1]["purpose"] == "验收" and report["results"][-1]["metrics"]["E1"]["召回"] == [3, 6]
    again, repeated, words = evaluator.run(regions)
    assert words == texts and repeated == requests
    assert [row["metrics"] for row in report["results"]] == [row["metrics"] for row in again["results"]]


def test_duplicate_replays_wrong_snapshot_and_mixed_dimensions_cannot_count(evaluator):
    area = json.loads(evaluator.SAMPLES.read_text())["regions"][:1]
    report, batches, texts = evaluator.run(area)
    replay = {"id": batches[0]["id"], "answer": {
        "pairs": [{"pairId": "p1", "relations": [], "abstention": "unknown"}],
    }}
    reviewed = evaluator.run(area, replays=[replay])[0]["results"][0]["metrics"]["E3"]
    assert reviewed["候选判断"] == [1, 8] and reviewed["弃权"] == 1 and reviewed["未核对通过"] == 7
    with pytest.raises(ValueError, match="多份"):
        evaluator.run(area, replays=[replay, replay])
    with pytest.raises(ValueError, match="冻结批次"):
        evaluator.run(area, replays=[{**replay, "id": "different"}])
    vectors = {"model": "测试", "vectors": {text: [1., 1.] for text in texts}}
    vectors["vectors"][texts[0]] = [1.]
    with pytest.raises(ValueError, match="维度"):
        evaluator.run(area, supplied=vectors)


def test_unknown_slots_are_not_backfilled_or_counted_as_isolated(evaluator):
    region = {"id": "test", "nodes": [
        {"id": node, "title": node, "turns": [["原文片段", "原文另一个片段"]]} for node in "abcde"
    ]}
    all_pairs = set(evaluator.combinations("abcde", 2))
    chosen = {pair: (1., None) for pair in [("a", "b"), ("a", "c"), ("a", "d"), ("a", "e")]}
    result = evaluator.evaluate(evaluator.corpus(region), chosen, {("a", "e"): {"cases": []}}, all_pairs, {("a", "b")})
    # a 的第四条 a-e 不能补到第一条未知位置。e 自己看到 a-e，b 含未知判断，不能算孤立。
    assert result["未裁决展示数"] == 2
    assert result["前三有效"] == [1, 5] and result["节点覆盖"] == [1, 2]
    assert result["孤立误推"] == [2, 2]
