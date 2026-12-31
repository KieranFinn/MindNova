"""回放与真实调用完全分开。本文件只在内存里喂 模型客户端 合成协议数据。"""
import asyncio
import json
import uuid

import httpx2 as httpx
import pytest

from domain.ports import LLMError
from infra import llm_client
from testing.live import run
from testing.live.guard import MODEL, ORIGIN, Budget, guard
from testing.recording.bundle import load, seal
from testing.recording.cassette import NoRecording, Recording, normalize, restore
from testing.recording.replay import Frame, Playback, ReplayTransport, ReplayedClient, sse
from testing.runner import recorded

MESSAGES = [{"role": "user", "content": "中文、emoji 和换行\n都要保留。"}]
PAYLOAD = {"model": MODEL, "messages": MESSAGES, "stream": True}
STRICT = {"response_format": {"type": "json_object"}}


def sample(request=PAYLOAD, **values):
    return dict(version=1, model=MODEL, fingerprint=normalize(request), text="第一行🔭\n向上抽象",
                status=200, usage={"prompt_tokens": 32, "completion_tokens": 24}, finish="stop", recordedChunks=2) | values


async def response(api, messages=MESSAGES, strict=False):
    return "".join([piece async for piece in api.chat_stream(messages, json_output=strict)])


def adapter(monkeypatch, deck, stream=True):
    def client(**kw):
        return httpx.AsyncClient(transport=ReplayTransport(deck, ORIGIN), timeout=kw["timeout"], trust_env=False)

    monkeypatch.setattr(llm_client, "AsyncClient", client)
    return llm_client.OpenAILLMClient("offline", MODEL, ORIGIN, use_stream=stream)


def record(folder, request=PAYLOAD, text="收到🔭", number=1):
    rec = Recording(folder, request, number)
    for piece in (text[:1], text[1:]):
        rec.observe({"choices": [{"delta": {"content": piece, "reasoning_content": "不可保存的思考"}}]})
    rec.observe({"choices": [{"delta": {}, "finish_reason": "stop"}]})
    rec.done = True
    rec.store(200, {"prompt_tokens": 18, "other": "不得落盘"})


@pytest.mark.parametrize("scenario", ["figures", "figure-extras", "figure-focus", "figure-grounded"])
def test_retired_tour_stops_at_manifest(tmp_path, scenario):
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"scenario": scenario}))
    assert scenario not in run.SCENARIOS and scenario not in recorded.EXPECTED
    with pytest.raises(NoRecording, match="Studio") as err:
        recorded.plan(tmp_path)
    assert err.value.code == "cassette_stale"
    with pytest.raises(NoRecording, match="Studio"):
        load(tmp_path, "roots", MODEL, ORIGIN)
    with pytest.raises(NoRecording, match="Studio"):
        seal(tmp_path, scenario, MODEL, ORIGIN)
    with pytest.raises(NoRecording, match="Studio"):
        run.tour(tmp_path, scenario, recording=tmp_path)
    assert list(tmp_path.iterdir()) == [manifest]


@pytest.mark.parametrize("scenario", ["roots", "analysis", "discovery"])
def test_current_tours_still_support_replay(tmp_path, scenario):
    assert scenario in run.SCENARIOS and scenario in recorded.EXPECTED
    record(tmp_path)
    seal(tmp_path, scenario, MODEL, ORIGIN)
    _, tapes = load(tmp_path, scenario, MODEL, ORIGIN)
    assert [row["text"] for row in tapes] == ["收到🔭"]


def test_bundle_checksum_adapter_order_and_scope(tmp_path):
    record(tmp_path)
    record(tmp_path, number=2)
    seal(tmp_path, "roots", MODEL, ORIGIN)
    with pytest.raises(FileExistsError):
        seal(tmp_path, "roots", MODEL, ORIGIN)
    _, tapes = load(tmp_path, "roots", MODEL, ORIGIN)
    assert len(tapes) == 2 and "思考" not in str(tapes) and "落盘" not in str(tapes)
    assert "emoji" not in str(tapes) and tapes[0]["done"]
    with pytest.raises(NoRecording, match="变化"):
        load(tmp_path, "analysis", MODEL, ORIGIN)
    path = next(tmp_path.glob("002-*.json"))
    path.write_text(path.read_text().replace("收到", "偷换"))
    with pytest.raises(NoRecording, match="校验值"):
        load(tmp_path, "roots", MODEL, ORIGIN)
    path.unlink()
    with pytest.raises(NoRecording):
        load(tmp_path, "roots", MODEL, ORIGIN)


@pytest.mark.parametrize("private", ["sk-" + "X" * 30, "Authorization: Bearer sensitive", "<think>hidden</think>",
                                      '{"api_key":"not-for-records"}', "密码 password=neverlog", "__sample_id_0__"])
def test_no_headers_reasoning_or_unbound_placeholders_are_saved(tmp_path, private):
    record(tmp_path, text=private)
    assert not list(tmp_path.iterdir())
    record(tmp_path, request={**PAYLOAD, "messages": [{"role": "user", "content": "Bearer neverlog"}]})
    assert not list(tmp_path.iterdir())


def test_ids_match_exactly_and_old_placeholders_cannot_bind(tmp_path):
    previous, current = str(uuid.uuid4()), str(uuid.uuid4())

    def prose(key):
        return normalize(PAYLOAD | {"messages": [{"role": "user", "content": "正文 " + key}]})

    assert prose(previous) != prose(current)
    record(tmp_path, PAYLOAD, f"合成答复 {previous}")
    assert not list(tmp_path.glob("*.json"))
    with pytest.raises(NoRecording, match="已退役"):
        restore(sample(text="混进普通文本 __sample_id_0__"), PAYLOAD)


@pytest.mark.parametrize("stream", [True, False])
async def test_adapter_decodes_unicode_and_whole_responses(monkeypatch, stream):
    tape = sample(PAYLOAD | {"stream": stream})
    deck = Playback([tape])
    assert await response(adapter(monkeypatch, deck, stream)) == tape["text"]
    assert deck.summary()["complete"] and deck.summary()["externalCalls"] == 0
    assert deck.events[0]["pieces"] >= 4 if stream else deck.events[0]["status"] == "delivered"


async def test_capture_and_replay_through_openaicompatible_adapter(tmp_path, monkeypatch):
    payload = sample()
    parts = [frame.data for frame in sse(payload, payload["text"])]
    async def answer(req):
        return httpx.Response(200, content=b"".join(parts), headers={"content-type": "text/event-stream"})
    folder = tmp_path / "samples"
    wrapped = guard(Budget(tmp_path / "cost.db"), httpx.MockTransport(answer), folder)
    async with httpx.AsyncClient(transport=wrapped) as client:
        await client.post(ORIGIN + "/chat/completions", json=PAYLOAD)
    seal(folder, "roots", MODEL, ORIGIN)
    _, tapes = load(folder, "roots", MODEL, ORIGIN)
    assert tapes[0]["done"] and tapes[0]["usage"] == payload["usage"]
    assert await response(adapter(monkeypatch, Playback(tapes, rate=10))) == payload["text"]


async def test_wrong_order_extra_requests_and_missing_response_never_leave_transport():
    deck = Playback([sample(), sample(PAYLOAD | STRICT)])
    api = ReplayTransport(deck, ORIGIN)
    async with httpx.AsyncClient(transport=api) as client:
        for endpoint, payload in [(ORIGIN, PAYLOAD | STRICT), ("https://other.invalid", PAYLOAD),
                                  (ORIGIN, PAYLOAD | {"max_tokens": 9}), (ORIGIN, PAYLOAD | {"model": "other"})]:
            with pytest.raises(NoRecording) as err:
                await client.post(endpoint + "/chat/completions", json=payload)
            assert err.value.code == "cassette_miss" and deck.consumed == 0
        await client.post(ORIGIN + "/chat/completions", json=PAYLOAD)
        assert deck.summary()["unused"] == 1
        await client.post(ORIGIN + "/chat/completions", json=PAYLOAD | STRICT)
        with pytest.raises(NoRecording):
            await client.post(ORIGIN + "/chat/completions", json=PAYLOAD)
    assert deck.misses == 5 and not deck.summary()["complete"]


async def test_strict_json_rejection_never_consumes_the_plain_chat_recording(monkeypatch):
    deck = Playback([sample(PAYLOAD | STRICT, status=400), sample(text='{"ok":true}')])
    api = adapter(monkeypatch, deck)
    with pytest.raises(LLMError) as refused:
        await response(api, strict=True)
    assert refused.value.code == "llm_bad_request" and "JSON" in str(refused.value)
    assert deck.consumed == 1 and deck.summary()["unused"] == 1 and deck.misses == 0
    assert await response(api) == '{"ok":true}'
    assert deck.summary()["complete"] and deck.consumed == 2
    one = [{"role": "system", "content": "GROUP_JSON\n取名"}, *MESSAGES]
    exactly = Playback([sample(PAYLOAD | STRICT | {"messages": one}, status=400)])
    with pytest.raises(LLMError) as err:
        await response(adapter(monkeypatch, exactly), one, strict=True)
    assert err.value.code == "llm_bad_request"
    assert exactly.summary()["complete"] and exactly.consumed == 1


@pytest.mark.parametrize("extra,code", [
    ({"status": 401}, "llm_auth_failed"), ({"status": 402}, "llm_no_balance"),
    ({"status": 404}, "llm_model_not_found"), ({"status": 413}, "llm_bad_request"),
    ({"status": 429}, "llm_rate_limited"), ({"status": 500}, "llm_failed"),
    ({"fault": "timeout"}, "llm_timeout"), ({"fault": "connect"}, "llm_unreachable"),
    ({"finish": None, "done": False}, "llm_interrupted"),
    ({"finish": "length"}, "llm_interrupted"), ({"finish": "content_filter"}, "llm_interrupted"),
    ({"text": "  "}, "llm_empty"),
    ({"wire": [Frame(b"data: {incomplete}\n\n")]}, "llm_interrupted"),
    ({"wire": [Frame(b"data: {"), Frame(fault="disconnect")]}, "llm_interrupted"),
])
async def test_protocol_failure_is_reported_without_retry(monkeypatch, extra, code):
    deck = Playback([sample(**extra)])
    with pytest.raises(LLMError) as err:
        await response(adapter(monkeypatch, deck))
    assert err.value.code == code and deck.consumed == 1 and deck.misses == 0


async def test_service_port_cancellation_and_wire_cancellation():
    port = Playback([sample(text="一句话" * 60)])
    stream = ReplayedClient(port, MODEL).chat_stream(MESSAGES)
    await anext(stream)
    await stream.aclose()
    assert port.events[0]["status"] == "cancelled" and not port.summary()["complete"]
    checkpoints = []
    async def checkpoint(index, piece):
        checkpoints.append((index, piece))
        await asyncio.sleep(0)
    deck = Playback([sample()], checkpoint=checkpoint)
    async with httpx.AsyncClient(transport=ReplayTransport(deck, ORIGIN)) as client:
        async with client.stream("POST", ORIGIN + "/chat/completions", json=PAYLOAD) as result:
            await anext(result.aiter_raw())
    assert checkpoints == [(1, 1)] and not deck.summary()["complete"]
    assert deck.events[0]["status"] == "cancelled"
    other = Playback([sample(PAYLOAD | STRICT)])
    assert await response(ReplayedClient(other, MODEL), strict=True) == sample()["text"]
    assert other.summary()["complete"]
