"""关系评测的录制边界。全部使用合成题、内存替身与临时用量账本。"""
import json
from types import SimpleNamespace

import pytest

from domain.ports import LLMError
from scripts import eval_matching
from testing.live.batches import _answer, _run
from testing.live.guard import Budget
from testing.recording.cassette import NoRecording

KEY = "synthetic-test-credential"
PRIVATE = "只在替身内部出现的字符串"


def decision(reason="上游变化引起下游变化"):
    relation = dict(
        kind="causal", direction="leftToRight", leftRefs=["p1l1"], rightRefs=["p1r1"],
        reason=reason, strength=0.65, conditions={"left": "输入为正"}, mechanism="沿梯度传播",
    )
    return {"pairs": [{"pairId": "p1", "relations": [relation]}]}


def test_only_visible_judgment_fields_survive_at_every_depth():
    candidate = decision()
    pair = candidate["pairs"][0]
    relation = pair["relations"][0]
    for level in (candidate, pair, relation, relation["conditions"]):
        level.update(reasoning_content=PRIVATE, request_headers={"debug": PRIVATE})
    assert _answer(json.dumps(candidate), KEY) == decision()


@pytest.mark.parametrize("marker", [
    "Bearer synthetic-value", "api_key=synthetic", "sk-abcdefghijklmnop", "ds-abcdefghijklmnop", KEY,
    "正文<reasoning>私有推理</reasoning>", "__sample_id_1__", "正文ABCDEF01-2345-6789-abcd-123456789012结束",
])
def test_sensitive_values_block_recording_after_json_unescape(marker):
    raw = json.dumps(decision(marker)).replace("<", r"\u003c").replace("-", r"\u002d")
    with pytest.raises(NoRecording):
        _answer(raw, KEY)


def test_a_late_unsafe_prompt_rejects_all_batches_before_first_call_or_record(tmp_path, capsys):
    source = tmp_path / "input"
    source.write_text('{"regions":[]}')
    budget = Budget(tmp_path / "usage.db")
    requests = [
        dict(id=str(i), region="样本", messages=[dict(role="system", content="规则"), dict(role="user", content=value)])
        for i, value in enumerate(["正常问题", KEY])
    ]
    frozen = SimpleNamespace(SAMPLES=source, run=lambda _: (None, requests, []))
    with pytest.raises(NoRecording):
        _run(tmp_path, KEY, budget, frozen, object())
    assert not list(tmp_path.glob("*.json")) and budget.summary()["calls"] == 0
    assert KEY not in capsys.readouterr().out


class LocalAnswers:
    """模拟已发生的物理请求。没有网络接口。"""

    def __init__(self, budget, answers):
        self.budget = budget
        self.answers = iter(answers)

    async def chat_stream(self, messages, json_output):
        assert json_output and messages[0]["content"].startswith("RELATION_JUDGE_JSON\n")
        answer, status = next(self.answers)
        number = self.budget.reserve("relation_judge", 100, 200)
        usage = {"prompt_tokens": 80, "completion_tokens": 45} if status == "ok" else None
        self.budget.finish(number, 503 if status == "failed" else 200, usage)
        if status == "failed":
            raise LLMError("fixture", PRIVATE)
        yield json.dumps(answer)


def test_frozen_batches_replay_only_checked_visible_answers_and_never_retry(tmp_path, capsys):
    budget = Budget(tmp_path / "usage.db")
    abstain = {"pairs": [dict(pairId="p1", relations=[], abstention="unknown")]}
    model = LocalAnswers(budget, [
        (dict(decision(), reasoning_content=PRIVATE), "ok"),
        (decision(KEY), "ok"),
        ({"pairs": 3, "extra": PRIVATE}, "ok"),
        (decision(PRIVATE), "unknown"),
        (decision(PRIVATE), "failed"),
        ({"pairs": [{"pairId": "p1", "relations": [decision(PRIVATE)]}]}, "ok"),
        (abstain, "ok"),
    ])
    assert _run(tmp_path, KEY, budget, eval_matching, model) == 1
    assert budget.summary()["calls"] == 7
    manifest = json.loads((tmp_path / "requests.json").read_text())
    answers = json.loads((tmp_path / "answers.json").read_text())
    assert all(set(item) == {"id", "region", "fingerprint"} for item in manifest)
    assert [item["id"] for item in manifest] == [row["id"] for row in answers]
    assert answers[0]["answer"] == decision() and answers[-1]["answer"] == abstain
    assert all(set(row) == {"id", "error"} for row in answers[1:-1])
    assert [row["error"] for row in answers[1:-1]] == [
        "unsuitable_answer", "unsuitable_answer", "unconfirmed_usage", "model_error", "unsuitable_answer",
    ]
    assert json.loads((tmp_path / "evaluation.json").read_text())["replays"] == 7
    saved = capsys.readouterr().out + "".join(p.read_text() for p in tmp_path.glob("*.json"))
    assert PRIVATE not in saved and KEY not in saved and "reasoning_content" not in saved
