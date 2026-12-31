import time
from contextlib import aclosing
from dataclasses import dataclass, replace
from typing import AsyncIterator, Awaitable, Callable, Literal

from domain.model_settings import ModelCatalog, ModelSettings, Provider, is_local_address, origin_of, validate_endpoint
from domain.ports import LLMClient, LLMError, ModelSettingsStore, ProfileVersionError
from services.errors import ConflictError, NotFoundError
from services.chat_quick import remember

CatalogReader = Callable[[str, str | None], Awaitable[ModelCatalog]]
_LOCAL_PRESETS = {"http://localhost:11434/v1", "http://localhost:1234/v1"}


def bound_key(store: ModelSettingsStore, previous: ModelSettings | None, url: str, typed: str | None) -> str | None:
    """同服务也可能有多个账号。只允许复用正在编辑的模板或显式绑定的环境凭据。"""
    origin = origin_of(url)
    own = previous.api_key if previous and previous.origin == origin else None
    return (typed or "").strip() or own or store.environment_key(origin)


@dataclass(frozen=True)
class ConnectionCheck:
    ok: bool
    message: str
    latency_ms: int | None = None
    version: int | None = None
    code: str | None = None


class SettingsService:
    def __init__(self, store: ModelSettingsStore, client_factory: Callable[[ModelSettings], LLMClient],
                 read_catalog: CatalogReader | None = None, *, real_only: bool = False):
        self.store = store
        self.client_factory = client_factory
        self.read_catalog = read_catalog
        self.real_only = real_only

    def current(self) -> ModelSettings:
        return self.store.load()

    def key_origins(self) -> list[str]:
        """哪些地址已经有密钥。只给地址，不给密钥。"""
        return sorted(self.store.known_keys())

    def locked(self) -> bool:
        return self.store.locked_by_environment()

    def draft(
        self, provider: Provider, model: str, base_url: str, api_key: str | None,
        expected_version: int | None = None,
    ) -> ModelSettings:
        """把界面提交的内容合成一份设置。

        没填密钥时，只会用属于这个地址的那一把：地址换了，别家的密钥不会跟着发过去。
        """
        snapshot = self.store.load_profiles()
        # 旧版测试请求若显式带了临时密钥可照常试连。环境变量锁下禁止借用启动凭据。
        if snapshot.locked and provider == "openai" and not (api_key or "").strip():
            raise ConflictError(snapshot.problem or "当前设置由启动环境指定，无法复用密钥测试其他模型", "profiles_locked")
        if expected_version is not None:
            if snapshot.locked:
                raise ConflictError(snapshot.problem or "启动时已经指定模型，当前只能查看设置", "profiles_locked")
            if snapshot.version != expected_version:
                raise ConflictError("另一窗口已修改模型，请重新加载设置再操作", "profiles_changed")
        current = snapshot.chat.settings
        if provider == "fake":
            if self.real_only:
                raise ValueError("请先连接对话模型")
            return replace(current, provider="fake")
        cleaned = ModelSettings(provider, model.strip(), base_url.strip().rstrip("/"), None)
        return replace(cleaned, api_key=bound_key(self.store, current, cleaned.base_url, api_key))

    async def catalog(
        self, base_url: str, scope: Literal["local", "chat", "template"], expected_version: int,
        api_key: str | None = None, profile_id: str | None = None,
    ) -> ModelCatalog:
        """读取目录不保存设置，不使用聊天接口，不保存能力验证标记。"""
        def snapshot():
            state = self.store.load_profiles()
            if state.locked:
                raise ConflictError("当前模型设置只读，不能获取模型列表", "profiles_locked")
            if state.version != expected_version:
                raise ConflictError("另一窗口已修改模型，请重新加载设置再操作", "profiles_changed")
            return state

        state = snapshot()
        url = base_url.strip().rstrip("/")
        validate_endpoint(url, None)
        if scope != "template" and profile_id is not None:
            raise ValueError("请核对当前模型模板")
        if scope == "local":
            if api_key is not None or url not in _LOCAL_PRESETS:
                raise ValueError("自动发现仅限预设的本机服务，不能携带凭据")
            key = None
        else:
            profile = state.chat if scope == "chat" else state.find(profile_id) if profile_id else None
            if profile_id and not profile:
                raise NotFoundError("模板已删除，请重新打开设置")
            key = bound_key(self.store, profile.settings if profile else None, url, api_key)
            validate_endpoint(url, key)
            if not key and not is_local_address(url):
                raise LLMError("llm_not_configured", "请先填写这个服务的 API 密钥，再获取模型。")
        if not self.read_catalog:
            raise LLMError("catalog_unavailable", "当前引擎不提供模型列表，请手动填写模型名称。")
        result = await self.read_catalog(url, key)
        snapshot()
        if scope == "chat" and not api_key and url == state.chat.settings.base_url.rstrip("/"):
            remember(state, result)
        return result

    def save(
        self, provider: Provider, model: str, base_url: str, api_key: str | None,
        expected_version: int | None = None,
    ) -> ModelSettings:
        if self.store.locked_by_environment():
            raise ConflictError("模型由启动时的环境变量 LLM_PROVIDER 指定，界面里改不了")
        settings = self.draft(provider, model, base_url, api_key, expected_version)
        if not settings.ready:
            raise ValueError("请填写这个地址对应的 API 密钥")
        try:
            self.store.save(settings, expected_version)
        except ProfileVersionError as error:
            raise ConflictError("另一窗口已修改模型，请重新加载设置再操作", "profiles_changed") from error
        return settings

    async def check(
        self, provider: Provider, model: str, base_url: str, api_key: str | None,
        expected_version: int | None = None,
    ) -> ConnectionCheck:
        """真的发一句话试试，而不是只看格式。"""
        settings = self.draft(provider, model, base_url, api_key, expected_version)
        if settings.provider == "fake":
            return ConnectionCheck(True, "离线演示不联网，随时可用")
        if not settings.ready:
            return ConnectionCheck(False, "请填写这个地址对应的 API 密钥", code="llm_not_configured")
        started = time.monotonic()
        question = [{"role": "user", "content": "只回复两个字：正常"}]
        try:
            async with aclosing(self.client_factory(replace(settings, output_limit=256)).chat_stream(question)) as stream:
                # 收到第一个字就够了，不等它说完
                answered = any([chunk async for chunk in _first(stream)])
        except LLMError as error:
            return ConnectionCheck(False, str(error), code=error.code)
        if not answered:
            return ConnectionCheck(False, "已经连上，但模型没有返回内容，请检查模型名称")
        latency = int((time.monotonic() - started) * 1000)
        return ConnectionCheck(True, f"连接正常，模型 {settings.model} 可用", latency)


async def _first(stream: AsyncIterator[str]) -> AsyncIterator[str]:
    async for chunk in stream:
        if chunk:
            yield chunk
            return
