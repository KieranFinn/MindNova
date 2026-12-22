import time
from contextlib import aclosing
from dataclasses import dataclass, replace
from typing import AsyncIterator, Callable

from domain.model_settings import ModelSettings, Provider
from domain.ports import LLMClient, LLMError, ModelSettingsStore
from services.errors import ConflictError


@dataclass(frozen=True)
class ConnectionCheck:
    ok: bool
    message: str
    latency_ms: int | None = None


class SettingsService:
    def __init__(self, store: ModelSettingsStore, client_factory: Callable[[ModelSettings], LLMClient]):
        self.store = store
        self.client_factory = client_factory

    def current(self) -> ModelSettings:
        return self.store.load()

    def key_origins(self) -> list[str]:
        """哪些地址已经有密钥。只给地址，不给密钥。"""
        return sorted(self.store.known_keys())

    def locked(self) -> bool:
        return self.store.locked_by_environment()

    def draft(
        self, provider: Provider, model: str, base_url: str, api_key: str | None
    ) -> ModelSettings:
        """把界面提交的内容合成一份设置。

        没填密钥时，只会用属于这个地址的那一把：地址换了，别家的密钥不会跟着发过去。
        """
        if provider == "fake":
            return replace(self.store.load(), provider="fake")
        cleaned = ModelSettings(provider, model.strip(), base_url.strip().rstrip("/"), None)
        typed = (api_key or "").strip()
        return replace(cleaned, api_key=typed or self.store.known_keys().get(cleaned.origin))

    def save(self, provider: Provider, model: str, base_url: str, api_key: str | None) -> ModelSettings:
        if self.store.locked_by_environment():
            raise ConflictError("模型由启动时的环境变量 LLM_PROVIDER 指定，界面里改不了")
        settings = self.draft(provider, model, base_url, api_key)
        if not settings.ready:
            raise ValueError("请填写这个地址对应的 API 密钥")
        self.store.save(settings)
        return settings

    async def check(self, provider: Provider, model: str, base_url: str, api_key: str | None) -> ConnectionCheck:
        """真的发一句话试试，而不是只看格式。"""
        settings = self.draft(provider, model, base_url, api_key)
        if settings.provider == "fake":
            return ConnectionCheck(True, "离线演示不联网，随时可用")
        if not settings.ready:
            return ConnectionCheck(False, "请填写这个地址对应的 API 密钥")
        started = time.monotonic()
        question = [{"role": "user", "content": "只回复两个字：正常"}]
        try:
            async with aclosing(self.client_factory(settings).chat_stream(question)) as stream:
                # 收到第一个字就够了，不等它说完
                answered = any([chunk async for chunk in _first(stream)])
        except LLMError as error:
            return ConnectionCheck(False, str(error))
        if not answered:
            return ConnectionCheck(False, "已经连上，但模型没有返回内容，请检查模型名称")
        latency = int((time.monotonic() - started) * 1000)
        return ConnectionCheck(True, f"连接正常，模型 {settings.model} 可用", latency)


async def _first(stream: AsyncIterator[str]) -> AsyncIterator[str]:
    async for chunk in stream:
        if chunk:
            yield chunk
            return
