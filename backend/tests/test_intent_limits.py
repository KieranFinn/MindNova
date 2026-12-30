"""实际 HTTP 解析、意图服务、SSE 和回执。只用进程内的模型传输。"""
import json

import pytest

from domain.model_json import closed_suggestions
from tests.test_intent import ROOT, start, use_model
from tests.test_model_wire import DONE, STOP, frame, wire

LIMIT = STOP.replace(b'"stop"', b'"length"')
HEADER = {"Accept": "text/event-stream"}
QUESTION = "哪一边更亮？"
BRANCH = {"title": "反射角", "question": "怎样验证入射角？"}


def last(response):
    return json.loads([line[6:] for line in response.text.splitlines() if line.startswith("data: ")][-1])


@pytest.mark.parametrize("stream", [True, False])
@pytest.mark.parametrize("limit", [None, 96, 8192])
async def test_limit_keeps_complete_fields_and_receipt_once(client, monkeypatch, stream, limit):
    node, body = await start(client)
    body.update(mode="branch", withDirections=True, limit=None)
    text = '<think>{"completion":"不可见"}</think>' + json.dumps(
        dict(completion=QUESTION, branches=[BRANCH, BRANCH]), ensure_ascii=False
    )[:-2] + ',{"title":"尾项","question":"没有写完'
    wire_data = [frame(text[:9]), frame(text[9:]), LIMIT, DONE] if stream else [
        json.dumps(dict(choices=[dict(message=dict(content=text), finish_reason="length")])).encode()]
    model, calls, closed = wire(monkeypatch, *wire_data)
    model.output_limit, model.use_stream = limit, stream
    use_model(model)
    for _ in range(2):
        response = await client.post(ROOT + node + "/intent", json=body, headers=HEADER)
        assert "event: suggestions" in response.text and "不可见" not in response.text
        result = last(response)
        assert result["branches"] == [BRANCH] and result["completion"] == QUESTION
        assert result["outputLimited"] and not result["missing"]
    assert len(calls) == 1 and closed == [True]
    sent = json.loads(calls[0].content)
    assert sent.get("max_tokens") == limit and ("max_tokens" in sent) == (limit is not None)


@pytest.mark.parametrize("payload, end, code", [
    ('{"completion":"半句', LIMIT, "intent_output_limit"),
    ('<think>{"completion":"不应显示"}', LIMIT, "intent_output_limit"),
    ('{"completion":"半句', STOP, "intent_format"),
    ('{"completion":"完整但断连？"}', b"", "intent_failed"),
])
async def test_does_not_commit_fragment_or_retry(client, monkeypatch, payload, end, code):
    node, body = await start(client)
    model, calls, _ = wire(monkeypatch, frame(payload), end, DONE)
    use_model(model)
    response = await client.post(ROOT + node + "/intent", json=body, headers=HEADER)
    assert "event: suggestions" not in response.text and "event: error" in response.text
    assert last(response)["code"] == code and len(calls) == 1


def test_partial_json_never_repairs_strings_objects_or_notes():
    assert closed_suggestions('{"note":{"completion":"错"},"branches":[{"title":"题","question":"问？"') == {}
    assert closed_suggestions('{"completion":"好？","branches":[') == {"completion": "好？"}
    assert closed_suggestions(r'{"completion":"\ud800","first":"\u706f\"？","background":"不写入"}') == {"first": '灯"？'}
    assert closed_suggestions('{"completion":"甲","completion":"乙"}') == {}
    assert closed_suggestions('junk {"completion":"越界"}') == {}
