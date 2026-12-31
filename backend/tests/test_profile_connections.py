"""P03 用真实 HTTP、合成数据、本机服务逐项核对协议、计费登记和模型隔离。"""

import asyncio
import json
import uuid

import pytest

from app.deps import (
    get_diagram_client, get_embedding_client, get_llm_client, get_relation_client, get_settings_store,
)
from app.main import app
from domain.model_profiles import ModelProfile
from domain.model_settings import ModelSettings
from domain.ports import LLMError
from infra.llm_client import OpenAILLMClient
from infra.model_probe import LocalEmbeddingClient
from services.answer_context import AnswerModel
from services.errors import AnalysisValidationError
from tests.http_helpers import LoopbackProvider
from tests.test_model_profiles import FULL, KEY, PROFILES, ROOT, put, route, state


class Provider(LoopbackProvider):
    """根据收到的 URL 与请求体回复，保留每次调用用于断言。"""

    def __init__(self):
        self.calls = []
        self.reply = "正常"
        self.structured = '{"ok":true}'
        self.status = 200
        self.redirect = ""
        self.vectors = None
        self.pause = asyncio.Event()
        self.pause.set()
        self.requested = asyncio.Event()

    async def __aexit__(self, *args):
        self.pause.set()
        await super().__aexit__(*args)

    async def handle(self, reader, writer):
        try:
            head = (await reader.readuntil(b"\r\n\r\n")).decode().split("\r\n")
            headers = {line.split(": ", 1)[0].lower(): line.split(": ", 1)[1] for line in head[1:] if ": " in line}
            body = json.loads(await reader.readexactly(int(headers["content-length"])))
            self.calls.append((head[0], headers.get("authorization"), body))
            self.requested.set()
            await self.pause.wait()
            extra = f"Location: {self.redirect}\r\n" if self.redirect else ""
            if self.status != 200:
                payload = {"error": {"message": KEY}}
            elif "/embeddings " in head[0]:
                default = [{"index": i, "embedding": [i + 1, 0.5]} for i in reversed(range(len(body["input"])))]
                payload = {"data": self.vectors if self.vectors is not None else default}
            else:
                text = self.structured if "JSON" in body["messages"][-1]["content"] else self.reply
                if body["stream"]:
                    writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
                    for choice in ({"delta": {"content": text}}, {"delta": {}, "finish_reason": "stop"}):
                        frame = {"object": "chat.completion.chunk", "choices": [{"index": 0, **choice}]}
                        writer.write(f"data: {json.dumps(frame)}\n\n".encode())
                    writer.write(b"data: [DONE]\n\n")
                    await writer.drain()
                    return
                payload = {"choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]}
            content = json.dumps(payload).encode()
            writer.write(
                f"HTTP/1.1 {self.status} X\r\n{extra}Content-Type: application/json\r\n"
                f"Content-Length: {len(content)}\r\nConnection: close\r\n\r\n".encode() + content
            )
            await writer.drain()
        finally:
            writer.close()


@pytest.mark.parametrize("task", [
    "RELATION_JUDGE_JSON", "GROUP_JSON", "DIAGRAM_JSON", "MERGE_POINTS_JSON", "MERGE_JSON",
    "ABSTRACTION_JSON", "FOLLOW_UPS_JSON", "BIGBANG_JSON",
])
async def test_one_call_promises_do_not_resend_if_the_provider_rejects_structured_output(task):
    async with Provider() as provider:
        provider.status = 400
        client = OpenAILLMClient(KEY, "single", provider.url)
        messages = [{"role": "system", "content": task + "\n只返回 JSON"}, {"role": "user", "content": "合成测试"}]
        with pytest.raises(LLMError):
            _ = [part async for part in client.chat_stream(messages, json_output=True)]
        assert len(provider.calls) == 1 and "response_format" in provider.calls[0][2]


@pytest.mark.parametrize("stream", [False, True])
async def test_practice_requests_json_and_studio_requests_html_without_retry(stream):
    async with Provider() as provider:
        settings = ModelSettings("openai", "test", provider.url, KEY)
        caps = ("chat", "stream") if stream else ("chat",)
        profile = ModelProfile("old", "旧模板", settings, capabilities=caps)
        wire = OpenAILLMClient(KEY, "test", provider.url, use_stream=profile.connection().use_stream)
        model = AnswerModel(profile, wire, lambda: None, lambda _: None)
        prompt = [{"role": "user", "content": "JSON"}]
        provider.structured = '{"diagram":{"title":"示意"}}'
        assert await model.ask(prompt) == {"diagram": {"title": "示意"}}
        provider.structured = "普通文字"
        with pytest.raises(AnalysisValidationError, match="JSON"):
            await model.ask(prompt)
        assert len(provider.calls) == 2
        for _, _, body in provider.calls:
            assert body["stream"] is stream and body["response_format"] == {"type": "json_object"}
        provider.reply = "<html><body><script>Studio.quickSort({values:[3,1]})</script></body></html>"
        chunks = model.chunks([{"role":"user", "content":"Studio"}], html=True)
        assert "".join([value async for value in chunks]) == provider.reply
        assert len(provider.calls) == 3
        assert provider.calls[-1][2]["stream"] is stream and "response_format" not in provider.calls[-1][2]


async def check(client, capability, version=1, request_id=None):
    return await client.post(f"{PROFILES}/second/test", json={
        "capability": capability, "expectedVersion": version, "requestId": request_id or str(uuid.uuid4()),
    })


async def test_each_capability_is_checked_separately_and_repeat_is_free(client):
    async with Provider() as provider:
        made = await put(client, "second", baseUrl=provider.url, capabilities=[*FULL, "embedding"])
        assert made.status_code == 200 and not provider.calls
        version = 1
        verified = []
        for capability in [*FULL, "embedding"]:
            request_id = str(uuid.uuid4())
            result = await check(client, capability, version, request_id)
            assert result.status_code == 200 and result.json()["ok"]
            assert KEY not in result.text
            assert (await check(client, capability, version, request_id)).json() == result.json()
            verified.append(capability)
            assert len(provider.calls) == len(verified)
            current = await state(client)
            assert current["profiles"][1]["verified"] == verified
            assert current["version"] == version + 1
            version += 1
        assert [body.get("stream") for _, _, body in provider.calls] == [False, True, True, None]
        assert [body.get("max_tokens") for _, _, body in provider.calls] == [256, 256, 256, None]
        assert provider.calls[-1][0].startswith("POST /v1/embeddings ")
        assert all(auth == f"Bearer {KEY}" for _, auth, _ in provider.calls)
        assert "messages" not in provider.calls[-1][2]
        # 换型号后，旧能力标记不再适用。
        edited = await put(client, "second", version=version, model="next", apiKey=None, baseUrl=provider.url)
        assert edited.json()["profiles"][1]["verified"] == []


@pytest.mark.parametrize(("capability", "problem"), [
    ("structured", "invalid"), ("structured", "wrong"), ("chat", "empty"), ("stream", "empty"),
    ("stream", "limit"), ("embedding", "limit"), ("embedding", "zero"),
])
async def test_failed_probe_does_not_replace_the_working_configuration_or_echo_provider(client, capability, problem):
    async with Provider() as provider:
        before = await put(client, "second", baseUrl=provider.url, capabilities=[*FULL, "embedding"])
        if problem == "limit":
            provider.status = 429
        elif problem == "empty":
            provider.reply = ""
        elif problem == "zero":
            provider.vectors = [{"index": 0, "embedding": [0, 0]}]
        else:
            provider.structured = KEY if problem == "invalid" else '{"ok":1}'
        request_id = str(uuid.uuid4())
        result = await check(client, capability, request_id=request_id)
        assert not result.json()["ok"] and KEY not in result.text
        assert (await check(client, capability, request_id=request_id)).text == result.text
        assert len(provider.calls) == 1 and (await state(client)) == before.json()


async def test_probe_finishing_after_edit_does_not_validate_the_new_model(client):
    async with Provider() as provider:
        await put(client, "second", baseUrl=provider.url)
        provider.pause.clear()
        task = asyncio.create_task(check(client, "chat"))
        await asyncio.wait_for(provider.requested.wait(), 2)
        assert (await put(client, "second", version=1, model="new", baseUrl=provider.url)).status_code == 200
        provider.pause.set()
        result = (await task).json()
        assert result["ok"] and "未更新" in result["message"]
        assert result["version"] == 1
        assert (await state(client))["profiles"][1]["verified"] == []


async def test_structured_check_is_tied_to_its_transport_and_account(client):
    async with Provider() as provider:
        made = await put(client, "second", baseUrl=provider.url)
        assert made.status_code == 200
        for version, cap in enumerate(("chat", "structured"), 1):
            result = (await check(client, cap, version)).json()
            assert result["ok"] and result["version"] == version + 1
        data = {"baseUrl": provider.url, "capabilities": ["chat", "structured"]}
        switched = await put(client, "second", version=3, apiKey=None, **data)
        assert switched.json()["profiles"][1]["verified"] == ["chat"]
        assert (await check(client, "structured", 4)).json()["ok"]
        assert [body["stream"] for _, _, body in provider.calls] == [False, True, False]
        assert [b.get("response_format") for _, _, b in provider.calls] == [None, {"type": "json_object"}, {"type": "json_object"}]
        changed = await put(client, "second", version=5, apiKey="synthetic-next", **data)
        assert changed.json()["profiles"][1]["verified"] == []
        assert (await check(client, "chat", 6)).json()["ok"]
        assert provider.calls[-1][1] == "Bearer synthetic-next"


async def test_rechecking_verified_capability_during_rekey_uses_previous_credentials_once(client):
    async with Provider() as provider:
        await put(client, "second", baseUrl=provider.url)
        assert (await check(client, "stream")).json()["version"] == 2
        provider.pause.clear()
        provider.requested.clear()
        task = asyncio.create_task(check(client, "stream", 2))
        await asyncio.wait_for(provider.requested.wait(), 2)
        changed = await put(client, "second", version=2, apiKey="other-fixture", baseUrl=provider.url)
        assert changed.status_code == 200
        provider.pause.set()
        result = (await task).json()
        assert result["ok"] and "未更新" in result["message"] and result["version"] == 2
        assert (await state(client))["profiles"][1]["verified"] == []
        assert [entry[1] for entry in provider.calls] == [f"Bearer {KEY}"] * 2


async def test_probe_and_embedding_cannot_forward_the_key_or_material_on_redirect(client):
    async with Provider() as first, Provider() as other:
        await put(client, "second", baseUrl=first.url, capabilities=[*FULL, "embedding"])
        first.status = 307
        first.redirect = f"{other.url}/chat/completions"
        for capability in ("embedding", "chat", "stream"):
            assert not (await check(client, capability)).json()["ok"]
        assert len(first.calls) == 3 and not other.calls


@pytest.mark.parametrize("bad", [
    [], [None, None],
    [{"index": 0, "embedding": [1]}, {"index": 0, "embedding": [2]}],
    [{"index": 0, "embedding": [1]}, {"index": 1, "embedding": [2, 3]}],
    [{"index": 0, "embedding": [1]}, {"index": 1, "embedding": [False]}],
    [{"index": 0, "embedding": [1]}, {"index": 1, "embedding": [float("nan")]}],
    [{"index": 0, "embedding": [1]}, {"index": 1, "embedding": [float("inf")]}],
])
async def test_local_vectors_are_reordered_and_checked(bad):
    with pytest.raises(ValueError, match="本机"):
        LocalEmbeddingClient(ModelSettings("openai", "x", "https://example.org/v1", KEY))
    async with Provider() as provider:
        client = LocalEmbeddingClient(ModelSettings("openai", "small", provider.url))
        assert await client.embed([]) == [] and not provider.calls
        assert await client.embed(["甲", "乙"]) == [[1.0, 0.5], [2.0, 0.5]]
        assert provider.calls[0][1] is None
        provider.vectors = bad
        with pytest.raises(LLMError, match="向量"):
            await client.embed(["甲", "乙"])


async def test_chat_budget_model_switch_and_non_streaming_answer(client):
    del app.dependency_overrides[get_llm_client]
    async with Provider() as first, Provider() as second:
        assert (await put(
            client, "second", baseUrl=first.url, capabilities=["chat"], inputBudget=128, outputLimit=27
        )).status_code == 200
        assert (await route(client, 1, chat="second")).status_code == 200
        region = (await client.post("/api/v1/regions", json={"name": "测试"})).json()
        root = f"/api/v1/nodes/{region['rootNodeId']}"
        estimate = (await client.post(f"{root}/context/estimate", json={"question": "长" * 200})).json()
        assert estimate["limit"] == 128 and estimate["missing"] > 0 and not first.calls
        rejected = await client.post(f"{root}/messages?stream=v2", json={"content": "长" * 200})
        assert rejected.status_code == 422 and not first.calls
        first.pause.clear()
        first.reply = "<think>未展示</think>第一套"
        task = asyncio.create_task(client.post(f"{root}/messages?stream=v2", json={"content": "测试一下"}))
        await asyncio.wait_for(first.requested.wait(), 2)
        assert (await put(client, "second", version=2, baseUrl=second.url, model="next")).status_code == 200
        first.pause.set()
        text = (await task).text
        assert "第一套" in text and "未展示" not in text and "event: done" in text
        assert len(first.calls) == 1 and not second.calls
        assert first.calls[0][2]["max_tokens"] == 27 and not first.calls[0][2]["stream"]
        answer = (await client.get(f"{root}/messages")).json()[-1]
        assert answer["context"]["limit"] == 128
        await client.post(f"{root}/messages?stream=v2", json={"content": "新一轮"})
        assert len(second.calls) == 1 and second.calls[0][2]["model"] == "next"


async def test_individual_tasks_respect_model_selection_and_inheritance(client):
    async with Provider() as provider:
        await put(client, "second", baseUrl=provider.url, capabilities=[*FULL, "embedding"])
        assert (await route(client, 1, diagram="second", embedding="second")).status_code == 200
        profiles = app.dependency_overrides[get_settings_store]().load_profiles()
        chat = await get_llm_client(profiles)
        diagram = await get_diagram_client(profiles, chat)
        assert await get_relation_client(profiles, chat) is chat
        embeddings = await get_embedding_client(profiles)
        assert (embeddings.model, embeddings.base_url) == ("model-b", provider.url)
        data = [{"role": "user", "content": "JSON"}]
        assert "".join([part async for part in diagram.chat_stream(data, json_output=True)]) == '{"ok":true}'
        assert len(provider.calls) == 1 and provider.calls[0][2]["max_tokens"] == 600


async def test_legacy_chat_profile_sends_json_without_extra_calls_or_fallback(client):
    del app.dependency_overrides[get_llm_client]
    async with Provider() as provider:
        saved = await put(client, "second", baseUrl=provider.url, capabilities=["chat"])
        profile = saved.json()["profiles"][1]
        assert profile["capabilities"] == ["chat", "structured"] and not profile["verified"]
        assert (await route(client, 1, chat="second", illustration="second", intent="second", practice="second")).status_code == 200
        assert not provider.calls
        provider.status = 400
        region = (await client.post("/api/v1/regions", json={"name": "测试"})).json()
        response = await client.post(f"/api/v1/regions/{region['id']}/abstract")
        assert response.status_code == 502 and "结构化" in response.text
        assert len(provider.calls) == 1 and provider.calls[0][2]["response_format"] == {"type": "json_object"}


async def test_legacy_connection_check_is_registered_and_does_not_echo_malformed_input(client):
    async with Provider() as provider:
        body = {
            "provider": "openai", "model": "m", "baseUrl": provider.url, "apiKey": KEY,
            "requestId": str(uuid.uuid4()),
        }
        for _ in range(2):
            response = await client.post(f"{ROOT}/model/test", json=body)
            assert response.json()["ok"] and KEY not in response.text
        assert len(provider.calls) == 1
        changed = await client.post(f"{ROOT}/model/test", json={**body, "apiKey": "another"})
        assert changed.status_code == 409
        malformed = await client.put(f"{ROOT}/model", json={**body, "apiKey": [KEY]})
        assert malformed.status_code == 422 and KEY not in malformed.text
