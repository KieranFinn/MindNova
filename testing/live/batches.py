"""评测只接受脚本从冻结样本生成的批次。无自定义提示词入口，响应按批次独立保存。"""
import asyncio
import json
import os
import re
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Annotated, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from testing.live.guard import MODEL, ORIGIN, Budget, guard
from testing.recording.cassette import ALIAS, ID, SECRET, THINKING, NoRecording, normalize
from testing.runner.sandbox import ROOT, Sandbox


class _Visible(BaseModel):
    # 与普通回放同样只存可见字段。嵌套对象也不能夹带供应商元数据或思考过程。
    model_config = ConfigDict(strict=True, extra="ignore", allow_inf_nan=False, hide_input_in_errors=True)


_Detail = Annotated[str, Field(max_length=240)]
_Text = Annotated[str, Field(max_length=500)]
_Reference = Annotated[str, Field(pattern=r"^p[1-8][lr][1-9][0-9]?$")]


class _Conditions(_Visible):
    left: _Detail | None = None
    right: _Detail | None = None


class _Relation(_Visible):
    kind: str
    direction: Literal["leftToRight", "rightToLeft", "symmetric"]
    reason: _Text
    leftRefs: list[_Reference]
    rightRefs: list[_Reference]
    strength: float | None = Field(None, ge=0, le=1)
    conditions: _Conditions | None = None
    mechanism: _Text | None = None
    component: _Detail | None = None
    usage: _Detail | None = None


class _Pair(_Visible):
    pairId: str = Field(pattern=r"^p[1-8]$")
    relations: list[_Relation] = Field(max_length=18)
    abstention: Literal["none", "unknown"] | None = None


class _Answer(_Visible):
    pairs: list[_Pair] = Field(min_length=1, max_length=8)


_PRIVATE = (SECRET, ALIAS, THINKING, re.compile(ID.pattern.replace(r"\b", ""), re.I), re.compile(r"(?i)ds-[a-z\d_-]{12,}"))


def _check(value: object, key: str) -> None:
    # 既查整份 JSON 中的键值组合，也查解码后的正文，防止转义掩盖敏感内容。
    if isinstance(value, str):
        if (key and key in value) or any(pattern.search(value) for pattern in _PRIVATE):
            raise NoRecording("材料含有不适合外发或保存的内容")
    elif isinstance(value, dict):
        for field, item in value.items():
            _check(field, key)
            _check(item, key)
    elif isinstance(value, list):
        for item in value:
            _check(item, key)


def _manifest(requests: list[dict], key: str) -> list[dict]:
    if not 1 <= len(requests) <= 7:
        raise NoRecording("冻结样本批次数有变化，请核对范围")
    result = []
    for sample in requests:
        _check(sample, key)
        messages = sample["messages"]
        fingerprint, _ = normalize({"model": MODEL, "messages": messages})
        if [msg["role"] for msg in messages] != ["system", "user"] or any(set(msg) != {"role", "content"} for msg in messages):
            raise NoRecording("冻结批次消息格式错误")
        # 完整提示可由冻结样本重建，不在录制目录再存一份。
        result.append(dict(id=sample["id"], region=sample["region"], fingerprint=fingerprint))
    return result


def _answer(text: str, key: str) -> dict:
    from domain.model_json import read_object
    from domain.relation_judge import KINDS

    _check(text, key)
    raw = read_object(text)
    _check(raw, key)
    try:
        parsed = _Answer.model_validate(raw)
    except ValidationError:
        raise NoRecording("评测回答结构不完整") from None
    if any(item.kind not in KINDS for pair in parsed.pairs for item in pair.relations):
        raise NoRecording("评测回答包含未知类型")
    return parsed.model_dump(exclude_none=True)


def evaluate(folder: Path, key: str, budget: Budget) -> int:
    isolated = Sandbox.create(folder, "evaluation")
    os.environ.update(isolated.environment())
    sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "backend")]
    import eval_matching as frozen
    from infra import llm_client

    def client(**kwargs):
        return httpx.AsyncClient(transport=guard(budget), timeout=kwargs["timeout"], follow_redirects=False, trust_env=False)

    llm_client.httpx = SimpleNamespace(AsyncClient=client)
    model = llm_client.OpenAILLMClient(key, MODEL, ORIGIN, probe=True)
    return _run(folder, key, budget, frozen, model)


def _run(folder: Path, key: str, budget: Budget, frozen, model) -> int:
    from domain.ports import LLMError

    before = budget.summary()["calls"]
    regions = json.loads(frozen.SAMPLES.read_text())["regions"]
    _, requests, _ = frozen.run(regions)
    manifest = _manifest(requests, key)
    (folder / "requests.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    answers = []
    failures = 0
    for index, sample in enumerate(requests):
        start = time.monotonic()
        mark = budget.summary()["calls"]
        print(f"批次 {index + 1}/{len(requests)} · {sample['id']} · {sample['region']}", flush=True)
        failure = ""
        try:
            async def collect():
                return "".join([part async for part in model.chat_stream(sample["messages"], json_output=True)])
            answer = _answer(asyncio.run(collect()), key)
        except LLMError:
            failure = "model_error"
        except NoRecording:
            failure = "unsuitable_answer"
        usage = budget.summary(mark, own=True)
        if usage["calls"] != 1 or usage["pending"]:
            failure = failure or "unconfirmed_usage"
        if failure:
            failures += 1
            row = dict(id=sample["id"], error=failure)
            print("该批中止，不重试", failure, flush=True)
        else:
            row = dict(id=sample["id"], answer=answer, model=MODEL, inputTokens=usage["input"],
                       outputTokens=usage["output"], elapsedMs=round(1000 * (time.monotonic() - start)))
            print(f"收到 {len(answer['pairs'])} 对结果 · {row['elapsedMs']} ms", flush=True)
        answers.append(row)
        (folder / "answers.json").write_text(json.dumps(answers, ensure_ascii=False, indent=2))
        (folder / "live.json").write_text(json.dumps(budget.summary(before, own=True), indent=2))
        if any(item["code"] in (401, 402, 403, 429) for item in usage["items"]):
            break
    report, _, _ = frozen.run(regions, replays=answers)
    (folder / "evaluation.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print("离线逐项核对已完成 · 用量记录", budget.summary(before, own=True)["calls"], "次，格式或用量缺失", failures, "批")
    return int(bool(failures) or len(answers) != len(requests))
