"""模型设置和适配器：密钥不外泄、不跟错地址，真实协议用本机假服务验证，不联网。"""

import json
import stat

import pytest

from app.config import Settings, settings
from domain.model_settings import ModelSettings
from domain.ports import LLMError
from infra.llm_client import FakeLLMClient, OpenAILLMClient, UnconfiguredLLMClient, client_for, normalize_messages
from infra.settings_store import FileModelSettingsStore
from infra.thinking_filter import ThinkingFilter
from services.errors import ConflictError
from services.settings_service import SettingsService
from tests.http_helpers import LoopbackProvider

SECRET = "test-secret-value"
DEFAULTS = ModelSettings("fake", "deepseek-chat", "https://api.deepseek.com/v1")


def service(tmp_path, locked=False, factory=client_for):
    store = FileModelSettingsStore(tmp_path / "private" / "model.json", DEFAULTS, locked)
    return SettingsService(store, factory)


def test_mac_requires_connection_without_switching_old_profiles_to_paid_models(monkeypatch):
    legacy = ModelSettings("fake", "old", "https://api.example.org", "saved")
    monkeypatch.setattr(settings, "mindnova_real_model_only", True)
    assert isinstance(client_for(legacy), UnconfiguredLLMClient)
    assert isinstance(client_for(ModelSettings("openai", "local", "http://localhost:11434/v1")), OpenAILLMClient)
    monkeypatch.setattr(settings, "mindnova_real_model_only", False)
    assert isinstance(client_for(legacy), FakeLLMClient)


def test_settings_survive_restart_in_a_private_file(tmp_path):
    service(tmp_path).save("openai", " deepseek-chat ", "https://api.deepseek.com/v1/", f" {SECRET} ")
    loaded = service(tmp_path).current()
    assert (loaded.provider, loaded.model, loaded.base_url, loaded.api_key) == (
        "openai", "deepseek-chat", "https://api.deepseek.com/v1", SECRET,
    )
    path = tmp_path / "private" / "model.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert [item.name for item in path.parent.iterdir()] == ["model.json"]
    assert SECRET not in repr(loaded)


def test_key_is_kept_for_the_same_address_and_never_follows_a_new_one(tmp_path):
    settings = service(tmp_path)
    settings.save("openai", "a", "https://api.deepseek.com/v1", SECRET)
    assert settings.save("openai", "b", "https://api.deepseek.com/beta", None).api_key == SECRET
    assert settings.draft("openai", "b", "https://elsewhere.example/v1", None).api_key is None
    assert settings.draft("openai", "b", "https://api.deepseek.com.evil.example/v1", None).api_key is None
    with pytest.raises(ValueError, match="密钥"):
        settings.save("openai", "b", "https://elsewhere.example/v1", None)
    assert settings.current().api_key == SECRET


def test_environment_keys_only_go_to_their_own_provider(tmp_path):
    """电脑上常有给别的工具用的 OPENAI_API_KEY，不能因为默认地址是 DeepSeek 就发过去。"""
    found = Settings(_env_file=None, openai_api_key="openai-key", deepseek_api_key=None).environment_keys()
    assert found == {"https://api.openai.com": "openai-key"}
    both = Settings(
        _env_file=None, openai_api_key="custom-key", openai_base_url="https://gateway.example/v1", deepseek_api_key="ds-key"
    ).environment_keys()
    assert both == {"https://gateway.example": "custom-key", "https://api.deepseek.com": "ds-key"}

    path = tmp_path / "model.json"
    store = FileModelSettingsStore(path, DEFAULTS, environment_keys={"https://api.deepseek.com": SECRET})
    settings = SettingsService(store, client_for)
    assert settings.key_origins() == ["https://api.deepseek.com"]
    assert settings.draft("openai", "m", "https://api.openai.com/v1", None).api_key is None
    assert settings.save("openai", "m", "https://api.deepseek.com", None).api_key == SECRET
    assert SECRET not in path.read_text(encoding="utf-8"), "环境变量里的密钥不抄进文件"
    assert settings.current().api_key == SECRET
    store.environment_keys = {}
    assert settings.current().api_key is None


def test_switching_to_offline_and_back_does_not_lose_the_connection(tmp_path):
    settings = service(tmp_path)
    settings.save("openai", "m", "https://api.deepseek.com/v1", SECRET)
    assert settings.save("fake", "", "", None).provider == "fake"
    assert isinstance(client_for(settings.current()), FakeLLMClient)
    assert settings.save("openai", "m", "https://api.deepseek.com/v1", None).api_key == SECRET


@pytest.mark.parametrize(
    ("model", "url", "key", "message"),
    [
        ("", "https://api.deepseek.com/v1", "k", "模型名称"),
        ("m", "api.deepseek.com", "k", "http"),
        ("m", "file:///etc/passwd", "k", "http"),
        ("m", "http://192.168.1.9:11434/v1", "k", "未加密"),
        ("m", "https://user:pass@example.com/v1", "k", "用户名"),
    ],
)
def test_unsafe_or_incomplete_settings_are_refused(tmp_path, model, url, key, message):
    with pytest.raises(ValueError, match=message):
        service(tmp_path).save("openai", model, url, key)


def test_local_service_needs_no_key(tmp_path):
    saved = service(tmp_path).save("openai", "llama3", "http://localhost:11434/v1", None)
    assert saved.ready and isinstance(client_for(saved), OpenAILLMClient)


def test_environment_choice_wins_so_tests_can_never_use_the_real_key(tmp_path):
    service(tmp_path).save("openai", "m", "https://api.deepseek.com/v1", SECRET)
    locked = service(tmp_path, locked=True)
    assert locked.current() == DEFAULTS
    with pytest.raises(ConflictError, match="LLM_PROVIDER"):
        locked.save("fake", "", "", None)


def test_damaged_settings_file_falls_back_to_defaults(tmp_path):
    path = tmp_path / "private" / "model.json"
    path.parent.mkdir()
    path.write_text("{不是 JSON", encoding="utf-8")
    assert service(tmp_path).current() == DEFAULTS


async def test_missing_key_only_fails_when_a_reply_is_needed():
    client = client_for(ModelSettings("openai", "m", "https://api.deepseek.com/v1"))
    assert isinstance(client, UnconfiguredLLMClient)
    with pytest.raises(LLMError) as caught:
        [chunk async for chunk in client.chat_stream([{"role": "user", "content": "x"}])]
    assert caught.value.code == "llm_not_configured"


def test_messages_are_reshaped_for_strict_providers():
    shaped = normalize_messages([
        {"role": "system", "content": "摘要"},
        {"role": "user", "content": "被中断的问题"},
        {"role": "system", "content": "知识"},
        {"role": "user", "content": "新问题"},
        {"role": "assistant", "content": "回答"},
    ])
    assert shaped == [
        {"role": "system", "content": "摘要\n\n知识"},
        {"role": "user", "content": "被中断的问题\n\n新问题"},
        {"role": "assistant", "content": "回答"},
    ]


class StubProvider(LoopbackProvider):
    """本机上的一个假供应商，说的是真实的 OpenAI 兼容流式协议。"""

    def __init__(self, status: int | list[int] = 200, chunks: tuple[str, ...] = ("正", "常", "🌱"), cut: bool = False):
        self.status, self.chunks, self.cut = status, chunks, cut
        self.requests: list[tuple[str, dict[str, str], dict]] = []

    async def handle(self, reader, writer):
        head = (await reader.readuntil(b"\r\n\r\n")).decode().split("\r\n")
        headers = {k.lower(): v for k, v in (line.split(": ", 1) for line in head[1:] if line)}
        body = json.loads(await reader.readexactly(int(headers["content-length"])))
        self.requests.append((head[0], headers, body))
        status = self.status[len(self.requests) - 1] if isinstance(self.status, list) else self.status
        if status != 200:
            text = json.dumps({"error": {"message": f"Incorrect API key provided: {SECRET}"}}).encode()
            writer.write(
                f"HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nx-should-retry: false\r\n"
                f"Content-Length: {len(text)}\r\nConnection: close\r\n\r\n".encode() + text
            )
        else:
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
            # 真实服务会穿插没有正文的片段：开头只有角色，结尾只有用量
            frames = [{"choices": [{"index": 0, "delta": {"role": "assistant", "content": ""}}]}]
            frames += [{"choices": [{"index": 0, "delta": {"content": text}}]} for text in self.chunks]
            if not self.cut:
                frames += [{"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}]
                frames += [{"choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3}}]
            for frame in frames:
                frame = {"id": "x", "object": "chat.completion.chunk", "created": 0, "model": "m", **frame}
                writer.write(f"data: {json.dumps(frame)}\n\n".encode())
            if not self.cut:
                writer.write(b"data: [DONE]\n\n")
        await writer.drain()
        writer.close()


async def test_adapter_speaks_the_real_streaming_protocol():
    async with StubProvider() as provider:
        client = OpenAILLMClient(SECRET, "deepseek-chat", provider.url)
        chunks = [chunk async for chunk in client.chat_stream([
            {"role": "user", "content": "你好"}, {"role": "system", "content": "知识"},
        ])]
    assert chunks == ["正", "常", "🌱"]
    line, headers, body = provider.requests[0]
    assert line.startswith("POST /v1/chat/completions")
    assert headers["authorization"] == f"Bearer {SECRET}"
    assert body["stream"] is True and body["model"] == "deepseek-chat"
    assert [item["role"] for item in body["messages"]] == ["system", "user"]


@pytest.mark.parametrize(
    ("status", "code"),
    [(401, "llm_auth_failed"), (402, "llm_no_balance"), (403, "llm_forbidden"), (404, "llm_model_not_found"),
     (429, "llm_rate_limited"), (400, "llm_bad_request"), (500, "llm_failed")],
)
async def test_provider_errors_become_plain_words_without_the_key(status, code):
    async with StubProvider(status) as provider:
        client = OpenAILLMClient(SECRET, "deepseek-chat", provider.url)
        with pytest.raises(LLMError) as caught:
            [chunk async for chunk in client.chat_stream([{"role": "user", "content": "你好"}])]
    assert caught.value.code == code
    assert len(provider.requests) == 1
    assert SECRET not in str(caught.value)


async def test_reply_cut_off_midway_is_not_taken_as_complete():
    received = []
    async with StubProvider(cut=True) as provider:
        client = OpenAILLMClient(SECRET, "m", provider.url)
        with pytest.raises(LLMError) as caught:
            async for chunk in client.chat_stream([{"role": "user", "content": "你好"}]):
                received.append(chunk)
    assert received == ["正", "常", "🌱"] and caught.value.code == "llm_interrupted"


@pytest.mark.parametrize("size", [1, 3, 7, 100])
@pytest.mark.parametrize(
    ("raw", "answer"),
    [
        ("<think>先想 {一下}</think>\n\n答案是 4", "答案是 4"),
        ("\n<think></think>直接回答", "直接回答"),
        ("标签 <think> 是什么？</think>", "标签 <think> 是什么？</think>"),
        ("<thing>不是思考标签", "<thing>不是思考标签"),
        ("<", "<"),
        ("<think>只想没说", ""),
        ("普通回答", "普通回答"),
    ],
)
def test_thinking_is_never_mixed_into_the_answer(raw, answer, size):
    thinking = ThinkingFilter()
    pieces = [thinking.feed(raw[at:at + size]) for at in range(0, len(raw), size)]
    assert "".join(pieces) + thinking.flush() == answer


async def test_adapter_drops_thinking_from_the_stream():
    async with StubProvider(chunks=("<thi", "nk>嗯", "…</think>\n", "\n正文")) as provider:
        client = OpenAILLMClient(SECRET, "m", provider.url)
        chunks = [chunk async for chunk in client.chat_stream([{"role": "user", "content": "你好"}])]
    assert chunks == ["正文"]


async def test_unreachable_service_is_reported_clearly():
    client = OpenAILLMClient(SECRET, "m", "http://127.0.0.1:9/v1")
    with pytest.raises(LLMError) as caught:
        [chunk async for chunk in client.chat_stream([{"role": "user", "content": "你好"}])]
    assert caught.value.code == "llm_unreachable"


async def test_connection_check_uses_a_real_round_trip(tmp_path):
    settings = service(tmp_path)
    async with StubProvider() as provider:
        good = await settings.check("openai", "deepseek-chat", provider.url, SECRET)
    async with StubProvider(401) as provider:
        bad_key = await settings.check("openai", "deepseek-chat", provider.url, SECRET)
    async with StubProvider(chunks=()) as provider:
        silent = await settings.check("openai", "deepseek-chat", provider.url, SECRET)
    assert good.ok and good.latency_ms is not None and "deepseek-chat" in good.message
    assert not bad_key.ok and "密钥无效" in bad_key.message and bad_key.code == "llm_auth_failed"
    assert not silent.ok and "没有返回内容" in silent.message
    assert not (await settings.check("openai", "m", "https://api.deepseek.com/v1", None)).ok
    assert (await settings.check("fake", "", "", None)).ok
    assert not (tmp_path / "private").exists(), "只是测试连接，不应该保存任何东西"


@pytest.mark.parametrize(("origin", "statuses", "sent"), [
    ("known", [200], [True]),
    ("known", [400, 200], [True, False]),  # 这个型号不认：去掉参数再发一次
    ("other", [200], [False]),
])
async def test_json_only_mode_is_used_where_documented(monkeypatch, origin, statuses, sent):
    async with StubProvider(statuses) as provider:
        if origin == "known":
            monkeypatch.setattr("infra.llm_client._JSON_MODE", {provider.url.removesuffix("/v1")})
        client = OpenAILLMClient(SECRET, "m", provider.url)
        chunks = [chunk async for chunk in client.chat_stream([{"role": "user", "content": "json"}], json_output=True)]
    assert "".join(chunks) == "正常🌱"
    assert ["response_format" in body for _, _, body in provider.requests] == sent
