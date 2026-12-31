"""只读列表与身份绑定。网络均为临时回环服务或拦截的传输。"""
import asyncio
import json

import httpx2
import pytest

from app import deps
from domain.model_settings import ModelCatalog
from domain.ports import LLMError
from infra import model_catalog
from infra.model_catalog import _parse, read_catalog
from tests.test_model_profiles import KEY, put

CATALOG = "/api/v1/settings/model/catalog"
LOCAL = "http://localhost:11434/v1"


async def test_scoped_keys_no_implicit_send_no_mutations(client, monkeypatch, tmp_path):
    assert (await put(client, "second")).status_code == 200
    address = "https://second.example/v1"
    assert (await client.put("/api/v1/settings/model", json={
        "expectedVersion": 1, "model": "chat", "provider": "openai", "baseUrl": address,
        "apiKey": "first-key",
    })).status_code == 200
    requests = []

    async def reader(url, key):
        requests.append((url, key))
        return ModelCatalog("openai", (), False)

    monkeypatch.setattr(deps, "read_catalog", reader)
    original = (tmp_path / "model.json").read_bytes()

    async def get(scope, url=address, status=200, **args):
        body = {"expectedVersion": 2, "scope": scope, "baseUrl": url, **args}
        result = await client.post(CATALOG, json=body)
        assert result.status_code == status, result.text
        assert KEY not in result.text and "first-key" not in result.text
        if status == 200:
            assert result.headers["cache-control"] == "no-store"
            assert result.json() == {"source": "openai", "models": [], "partial": False}

    await get("local", LOCAL)
    await get("chat")
    await get("template", profileId="second")
    await get("template", profileId="second", apiKey="new")
    await get("template", status=502)
    await get("template", "https://other.example", 502, profileId="second")
    await get("chat", "http://other.example", 422, apiKey="first-key")
    await get("chat", status=409, expectedVersion=1)
    await get("chat", status=422, profileId="second")
    await get("template", status=404, profileId="gone")
    await get("local", LOCAL, 422, apiKey="first-key")
    await get("local", LOCAL + "/else", 422)
    await get("local", address, 422)
    await get("local", LOCAL, 422, extra=KEY)
    assert requests == [(LOCAL, None), (address, "first-key"), (address, KEY), (address, "new")]
    assert original == (tmp_path / "model.json").read_bytes()


async def test_stale_after_catalog_returns(client, monkeypatch):
    async def changed(url, key):
        assert (await put(client, "second")).status_code == 200
        return ModelCatalog("openai", (), False)

    monkeypatch.setattr(deps, "read_catalog", changed)
    body = dict(expectedVersion=0, scope="local", baseUrl=LOCAL)
    assert (await client.post(CATALOG, json=body)).status_code == 409


async def test_deepseek_efforts_reach_catalog_response(client, monkeypatch):
    service = "https://api.deepseek.com"
    http_client = httpx2.AsyncClient

    async def stub(request):
        assert request.method == "GET" and str(request.url) == service + "/models"
        rows = [{
            "id": name, "context_window": 1048576, "max_output_tokens": 393216,
            "effort": {"supported_levels": ["low", "high", "max"], "default_level": "high"},
        } for name in ("deepseek-flash", "deepseek-v4-pro")]
        rows.append({"id": "unlisted-capabilities"})
        raw = json.dumps({"data": rows}).encode()
        return httpx2.Response(200, stream=httpx2.ByteStream(raw))

    monkeypatch.setattr(model_catalog, "AsyncClient",
                        lambda **opts: http_client(transport=httpx2.MockTransport(stub), **opts))
    response = await client.post(CATALOG, json={
        "expectedVersion": 0, "scope": "chat", "baseUrl": service, "apiKey": KEY,
    })
    assert response.status_code == 200
    assert KEY not in response.text
    flash, pro, legacy = response.json()["models"]
    for model in (flash, pro):
        assert model["contextWindow"] == 1048576 and model["maxOutputTokens"] == 393216
        assert model["reasoningEfforts"] == ["low", "high", "max"]
        assert model["defaultEffort"] == "high" and model["canDisableThinking"] is True
    assert legacy == {"id": "unlisted-capabilities", "cloud": False, "embeddingOnly": False}


def test_workbuddy_levels_and_model_specific_off_switch():
    data = {"data": [
        {"id": "kimi-k3.2-flash", "only_reasoning": True, "owned_by": "workbuddy",
         "reasoning_supported_efforts": ["low", "medium", "high", "xhigh", "max"],
         "reasoning_default_effort": "high", "context_length": 1000000, "max_output_tokens": 128000},
        {"id": "deepseek-v4.1-flash", "only_reasoning": True, "owned_by": "workbuddy",
         "supported_reasoning_levels": [{"effort": level} for level in ("low", "high", "max")],
         "reasoning_default_effort": "high"},
    ]}
    kimi, deepseek = _parse(json.dumps(data).encode(), KEY, False, "http://127.0.0.1:7864/v1").models
    assert kimi.reasoning_efforts == ("low", "medium", "high", "xhigh", "max")
    assert kimi.context_window == 1000000 and kimi.max_output_tokens == 128000
    assert deepseek.reasoning_efforts == ("low", "high", "max")
    assert kimi.default_effort == deepseek.default_effort == "high"
    assert not kimi.can_disable_thinking and deepseek.can_disable_thinking


def test_untrusted_levels_never_expose_secrets_or_unsupported_options():
    data = {"data": [
        {"id": "deepseek-flash", "effort": {"supported_levels": [
            None, False, "low", "low", {}, [], "none", "attack", KEY, "max",
        ], "default_level": KEY}, "max_output_tokens": True, "can_disable_thinking": True},
        {"id": "deepseek-v4.1-flash", "owned_by": "unknown", "reasoning_default_effort": "high",
         "reasoning_supported_efforts": ["low"], "max_output_tokens": 2**53},
        {"id": "disabled", "supports_reasoning": False, "reasoning_supported_efforts": ["low"]},
        {"id": "bad", "effort": ["max"], "supported_reasoning_levels": "low", "max_output_tokens": -1},
    ]}
    result = _parse(json.dumps(data).encode(), KEY, False, "https://other.example/v1")
    assert KEY not in repr(result)
    assert [m.reasoning_efforts for m in result.models] == [("low", "max"), ("low",), (), ()]
    assert not any(m.default_effort or m.max_output_tokens or m.can_disable_thinking for m in result.models)


def test_catalog_minimal_metadata_and_malformed_entries():
    data = {"models": [
        {"name": "local", "size": 2444, "details": {"parameter_size": "2B", "quantization_level": "Q4"}},
        {"name": "local"}, {"model": "new:cloud"}, {"name": "remote", "remote_host": "hidden"},
        {"name": "vector", "capabilities": ["embedding"]}, {"name": "x" + KEY}, None, {"name": "<tag>"},
    ]}
    result = _parse(json.dumps(data).encode(), KEY, True)
    assert result.source == "ollama" and result.partial and len(result.models) == 4
    local, cloud, remote, vector = result.models
    assert (local.id, local.parameters, local.quantization, local.size_bytes) == ("local", "2B", "Q4", 2444)
    assert not local.cloud and cloud.cloud and remote.cloud and vector.embedding_only
    assert KEY not in str(result) and "hidden" not in str(result)
    for invalid in [b"null", b"{}", b"not json", b'{"data":[{}]}']:
        with pytest.raises(LLMError, match="无法识别"):
            _parse(invalid, None, False)


async def test_native_fallback_no_redirects_and_no_chat(monkeypatch):
    seen = []
    client = httpx2.AsyncClient

    async def stub(request):
        seen.append((request.method, request.url.path, request.headers.get("Authorization")))
        if request.url.path == "/api/tags":
            return httpx2.Response(404)
        if request.url.path == "/v1/models":
            payload = json.dumps({"data": [{"id": "safe", "context_window": 8000}]}).encode()
            return httpx2.Response(200, stream=httpx2.ByteStream(payload))
        return httpx2.Response(307, headers={"location": "https://untrusted.example"})

    monkeypatch.setattr(model_catalog, "AsyncClient",
                        lambda **opts: client(transport=httpx2.MockTransport(stub), **opts))
    assert (await read_catalog(LOCAL, None)).models[0].context_window == 8000
    with pytest.raises(LLMError) as error:
        await read_catalog("https://first.example", KEY)
    assert error.value.code == "catalog_redirect"
    assert seen == [("GET", "/api/tags", None), ("GET", "/v1/models", None), ("GET", "/models", "Bearer " + KEY)]


@pytest.mark.parametrize(("status", "data", "code"), [
    (200, b'{"data":[]}', None), (401, KEY.encode(), "llm_auth_failed"),
    (405, KEY.encode(), "catalog_unsupported"), (200, b"x" * 2097153, "catalog_size"),
])
async def test_loopback_catalog_uses_real_stream_and_bounds(status, data, code):
    async def respond(reader, writer):
        try:
            head = await reader.readuntil(b"\r\n\r\n")
            assert head.startswith(b"GET /v1/models HTTP/") and b"authorization" not in head.lower()
            writer.write(f"HTTP/1.1 {status} Test\r\nContent-Length: {len(data)}\r\n\r\n".encode() + data)
            await writer.drain()
        finally:
            writer.close()

    async with await asyncio.start_server(respond, "127.0.0.1", 0) as server:
        url = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}/v1"
        if code:
            with pytest.raises(LLMError) as caught:
                await read_catalog(url, None)
            assert caught.value.code == code and KEY not in str(caught.value)
        else:
            assert not (await read_catalog(url, None)).models
