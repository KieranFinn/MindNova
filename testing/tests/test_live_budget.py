"""只做本地合同测试，不读任何真实凭据，也不发送请求。"""
import json

import httpx2 as httpx
import pytest

from testing.live.guard import Budget, MAX_CALLS, MODEL, ORIGIN, guard


def body():
    return dict(model=MODEL, stream=True, messages=[{"role": "user", "content": "一段合成样本"}])


def test_live_limits_survive_process_restarts_and_unknown_charges(tmp_path):
    ledger = tmp_path / "usage.db"
    budget = Budget(ledger)
    for i in range(MAX_CALLS):
        budget.reserve("abstract", 1300, 1200)
    with pytest.raises(ValueError):
        Budget(ledger).reserve("chat", 12, 66)
    assert Budget(ledger).summary()["pending"] == MAX_CALLS
    assert Budget(ledger).summary()["calls"] == MAX_CALLS
    assert Budget(ledger).summary()["ceiling"] < 4


@pytest.mark.parametrize("where,attrs", [
    ("https://other.invalid", {}), ("http://api.deepseek.com", {}),
    (ORIGIN, {"tools": [{"type": "function"}]}), (ORIGIN, {"model": "unexpected"}),
    (ORIGIN, {"messages": [{"role": "user", "content": "很多" * 5000}]}),
])
async def test_live_rejects_unauthorized_payloads(tmp_path, where, attrs):
    ledger = Budget(tmp_path / "cost.db")
    transport = httpx.MockTransport(lambda req: pytest.fail("不应发出"))
    async with httpx.AsyncClient(transport=guard(ledger, transport)) as client:
        with pytest.raises(ValueError):
            await client.post(where + "/chat/completions", json=body() | attrs)
    assert not ledger.summary()["calls"]


async def test_live_budget_preserves_sse_and_records_usage(tmp_path):
    info = {"prompt_tokens": 51, "completion_tokens": 26}
    payload = b'data: {"choices":[]}\n\ndata: ' + json.dumps({"usage": info}).encode() + b'\n\ndata: [DONE]\n'
    def answer(req):
        data = json.loads(req.content)
        assert data["max_tokens"] <= 7200 and data["stream_options"]["include_usage"]
        return httpx.Response(200, content=payload, headers={"content-type": "text/event-stream"})
    ledger = Budget(tmp_path / "usage.db")
    async with httpx.AsyncClient(transport=guard(ledger, httpx.MockTransport(answer))) as client:
        response = await client.post(ORIGIN + "/chat/completions", json=body())
    assert response.content == payload
    totals = ledger.summary()
    assert totals["calls"] == 1 and totals["pending"] == 0 and totals["input"] == 51 and totals["output"] == 26
    assert totals["ceiling"] == pytest.approx((51 * 2 + 26 * 8) / 1_000_000)

async def test_sdk_closing_at_done_does_not_lose_vendor_usage(tmp_path):
    ledger = Budget(tmp_path / "usage.db")
    class Bytes(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"usage":nu'
            yield b'll}\r\n\r\ndata: {"usage":{"prompt_tokens":10,"completion_tokens":25}}\r\n'
            yield b'\r\ndata: [DONE]\r\n\r\n'
            pytest.fail("模型客户端 不再索取下一块")

    transport = httpx.MockTransport(lambda req: httpx.Response(200, stream=Bytes()))
    async with httpx.AsyncClient(transport=guard(ledger, transport)) as client:
        async with client.stream("POST", ORIGIN + "/chat/completions", json=body()) as response:
            async for line in response.aiter_lines():
                if line == "data: [DONE]":
                    break
    assert ledger.summary()["pending"] == 0
    assert ledger.summary()["output"] == 25


def test_live_ledger_is_shared_but_usage_never_crosses_scenarios(tmp_path):
    a = Budget(tmp_path / "cost.db", "a")
    b = Budget(tmp_path / "cost.db", "b")
    x, y = a.reserve("chat", 800, 7200), b.reserve("report", 1650, 7200)
    a.finish(x, 200, {"prompt_tokens": 96, "completion_tokens": 333})
    assert a.summary()["calls"] == b.summary()["calls"] == 2
    assert a.summary(own=True)["output"] == 333
    assert a.summary(own=True)["pending"] == 0
    assert b.summary(own=True)["items"][0]["id"] == y
    assert b.summary(own=True)["pending"] == 1
