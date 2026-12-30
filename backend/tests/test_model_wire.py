"""不出进程的协议检查。分帧、结束、取消和计次走与 Mac 应用同一条路径。"""
import json

import httpx2
import pytest

from domain.ports import LLMError
from infra import llm_client

PROMPT = [{"role": "user", "content": "合成输入"}]
URL = "http://127.0.0.1:9317/v1"
STOP = b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
DONE = b"data: [DONE]\n\n"


def frame(text):
    return ('data: {"choices":[{"delta":{"content":' + json.dumps(text, ensure_ascii=False) + '}}]}\r\n\r\n').encode()


def wire(monkeypatch, *parts, status=200, probe=False):
    requests, closed = [], []

    class Stream(httpx2.AsyncByteStream):
        async def __aiter__(self):
            for part in parts:
                if isinstance(part, Exception):
                    raise part
                yield part

        async def aclose(self):
            closed.append(True)

    async def request(data):
        requests.append(data)
        headers = {"content-type": "text/event-stream; charset=utf-8", "location": "https://example.invalid"}
        return httpx2.Response(status, headers=headers, stream=Stream())

    def local(**options):
        assert not options["follow_redirects"] and not options["trust_env"]
        return httpx2.AsyncClient(transport=httpx2.MockTransport(request), **options)

    monkeypatch.setattr(llm_client, "AsyncClient", local)
    monkeypatch.setattr(llm_client, "_JSON_MODE", {"http://127.0.0.1:9317"})
    return llm_client.OpenAILLMClient("offline", "demo", URL + "/", output_limit=64, probe=probe), requests, closed


async def test_split_codepoints_header_comments_reasoning_usage_and_eof(monkeypatch):
    chunk = frame("<thi") + frame("nk>仅作试验</thi") + frame("nk>🌓答案")
    headers = b": comment\r\n\r\nid: 1\n\nevent: ping\ndata: {}\n\n"
    tail = b'data: {"usage":{"completion_tokens":16}}\n\n'
    client, calls, closed = wire(monkeypatch, headers, *(bytes([b]) for b in chunk), STOP, tail, DONE)
    assert "".join([x async for x in client.chat_stream(PROMPT)]) == "🌓答案"
    assert len(calls) == 1
    assert str(calls[0].url) == URL + "/chat/completions"
    assert json.loads(calls[0].content) == {"model": "demo", "messages": PROMPT, "stream": True, "max_tokens": 64}
    assert closed == [True]


async def test_closing_early_immediately_releases_the_provider(monkeypatch):
    client, calls, closed = wire(monkeypatch, frame("第一个"), frame("后一个"), STOP, DONE)
    result = client.chat_stream(PROMPT)
    assert await anext(result) == "第一个"
    await result.aclose()
    assert len(calls) == 1 and closed == [True]


@pytest.mark.parametrize("parts, code", [
    ([httpx2.ReadTimeout("private")], "llm_timeout"),
    ([frame("部分"), httpx2.ReadTimeout("private")], "llm_interrupted"),
    ([frame("部分"), b'event: error\ndata: {"message":"private"}\n\n', STOP], "llm_interrupted"),
    ([frame("部分"), b'data: {"error":{"message":"private"}}\n\n', STOP], "llm_interrupted"),
    ([frame("部分"), DONE], "llm_interrupted"),
    ([frame("部分"), STOP, DONE, httpx2.ReadError("private")], ""),
])
async def test_timeout_and_end_are_distinct(monkeypatch, parts, code):
    client, calls, closed = wire(monkeypatch, *parts)
    result = []
    try:
        async for text in client.chat_stream(PROMPT):
            result.append(text)
    except LLMError as exc:
        assert code and exc.code == code and "private" not in str(exc)
    else:
        assert not code and result == ["部分"]
    assert len(calls) == 1 and closed == [True]


@pytest.mark.parametrize("task", ["NODE_BASIS_JSON", "PRACTICE_COACH_JSON", "INTENT_COMBINED_JSON",
                                 "INTENT_CHAT_JSON", "INTENT_BRANCH_JSON", "INTENT_BRANCHES_JSON"])
async def test_lightweight_tasks_only_send_once(monkeypatch, task):
    client, calls, _ = wire(monkeypatch, b"private", status=400)
    client.output_limit = None
    with pytest.raises(LLMError):
        messages = [{"role": "system", "content": task + "\n只输出 JSON"}, *PROMPT]
        _ = [x async for x in client.chat_stream(messages, json_output=True)]
    assert len(calls) == 1
    assert "max_tokens" not in json.loads(calls[0].content)


@pytest.mark.parametrize("status, count, probe", [(307, 1, False), (400, 2, False), (400, 1, True), (429, 1, False)])
async def test_only_explicit_format_fallback_can_repeat(monkeypatch, status, count, probe):
    client, calls, _ = wire(monkeypatch, b"private", status=status, probe=probe)
    with pytest.raises(LLMError) as caught:
        _ = [x async for x in client.chat_stream(PROMPT, json_output=True)]
    assert "private" not in str(caught.value) and len(calls) == count
    assert json.loads(calls[0].content)["response_format"] == {"type": "json_object"}
    if count == 2:
        assert "response_format" not in json.loads(calls[1].content)


def test_long_hidden_text_holds_only_the_possible_closing_tag():
    f = llm_client.ThinkingFilter()
    assert f.feed("<think>" + "合成推理" * 10_000 + "</thin") == ""
    assert len(f._pending) < len(f.CLOSE)
    assert f.feed("k>  最后正文") == "最后正文"
