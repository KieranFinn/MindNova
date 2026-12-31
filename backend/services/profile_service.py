"""模型模板的管理与能力实测。发送中途改配置，不会换掉已经选好的连接。"""

import time
from contextlib import aclosing
from dataclasses import replace
from typing import AsyncIterator

from domain.message import LLMMessage
from domain.model_profiles import Capability, IntentSource, ModelProfile, ModelProfiles, Task
from domain.model_settings import ModelSettings, Provider
from domain.ports import CapabilityProbe, LLMClient, LLMError, ModelSettingsStore, ProfileVersionError
from services.errors import ConflictError, NotFoundError
from services.chat_quick import select
from services.settings_service import ConnectionCheck, bound_key
from services.tokens import CharTokenEstimator

_CHANGED = ("模型设置已经在别处改过，请重新打开设置", "profiles_changed")


def require_model_version(current: int, expected: int | None, *, started: bool = False) -> None:
    """仅在真正要调用模型时校验。已有结果可以按原编号取回，旧客户端可不带版本。"""
    if expected is not None and current != expected:
        message = "本次生成未保存，已发出的请求可能计费" if started else "未发送"
        raise ConflictError(f"模型设置已经变化，{message}。请在设置里重新加载并核对模板", "profiles_changed")


class ProfileService:
    def __init__(self, store: ModelSettingsStore, probe: CapabilityProbe, *, real_only: bool = False):
        self.store = store
        self.probe = probe
        self.real_only = real_only

    def current(self) -> ModelProfiles:
        return self.store.load_profiles()

    def _mutable(self, expected_version: int) -> ModelProfiles:
        state = self.current()
        if state.locked:
            raise ConflictError(state.problem or "模型由启动时的环境变量 LLM_PROVIDER 指定，界面里改不了", "profiles_locked")
        if state.version != expected_version:
            raise ConflictError(*_CHANGED)
        return state

    def _save(self, state: ModelProfiles) -> ModelProfiles:
        try:
            return self.store.save_profiles(state)
        except ProfileVersionError as error:
            raise ConflictError(*_CHANGED) from error

    @staticmethod
    def _require(state: ModelProfiles, profile_id: str) -> ModelProfile:
        if profile := state.find(profile_id):
            return profile
        raise NotFoundError("找不到这套模型，请重新打开设置")

    def put(
        self, profile_id: str, expected_version: int, name: str, provider: Provider, model: str,
        base_url: str, api_key: str | None, input_budget: int | None, output_limit: int | None,
        capabilities: list[Capability],
    ) -> ModelProfiles:
        state = self._mutable(expected_version)
        old = state.find(profile_id)
        if provider == "fake":
            if self.real_only:
                raise ValueError("请先连接对话模型")
            if api_key or base_url or model:
                raise ValueError("离线演示不需要网址、模型名和密钥")
            settings = replace(old.settings, provider="fake") if old else ModelSettings("fake", "", "")
        else:
            cleaned = ModelSettings("openai", model.strip(), base_url.strip().rstrip("/"))
            key = bound_key(self.store, old.settings if old else None, cleaned.base_url, api_key)
            settings = replace(cleaned, api_key=key)
            if not settings.ready:
                raise ValueError("请填写这个地址对应的 API 密钥")
        profile = ModelProfile(profile_id, name.strip(), settings, input_budget, output_limit, tuple(capabilities))
        if old and settings == old.settings and provider == "openai" and "chat" in capabilities:
            choices = old.chat_choices
            if output_limit and output_limit != old.output_limit and old.choice:
                if old.choice.max_output_tokens and output_limit > old.choice.max_output_tokens:
                    raise ValueError("输出上限超过当前对话型号的最大输出，请调低上限或另建模板")
                if old.choice.context_window and output_limit + 128 > old.choice.context_window:
                    raise ValueError("请为当前对话型号保留至少 128 token 输入空间")
            if (input_budget, output_limit) != (old.input_budget, old.output_limit):
                choices = tuple(replace(c, input_budget=None) for c in choices)
            profile = replace(profile, chat_choices=choices)
        if old and (old.settings, old.output_limit, old.input_budget) == (settings, output_limit, input_budget):
            # 结构化检测与正式调用走同一条传输路径。切换流式后需要重新实测该路径。
            stream_changed = ("stream" in old.capabilities) != ("stream" in profile.capabilities)
            verified = tuple(c for c in old.verified if c in profile.capabilities and not (stream_changed and c == "structured"))
            profile = replace(profile, verified=verified)
        return self._save(state.with_profile(profile))

    def delete(self, profile_id: str, expected_version: int) -> ModelProfiles:
        state = self._mutable(expected_version)
        self._require(state, profile_id)
        if state.default_id == profile_id or profile_id in state.tasks.values():
            raise ConflictError("这套模型正在使用，先更改默认模型和任务分配再删除", "profile_in_use")
        return self._save(replace(state, profiles=tuple(p for p in state.profiles if p.id != profile_id)))

    def quick(self, expected_version: int, profile_id: str, **change) -> ModelProfiles:
        state = self._mutable(expected_version)
        updated = select(state, self._require(state, profile_id), change)
        return self._save(updated) if updated != state else state

    def assign(self, expected_version: int, default_id: str, tasks: dict[Task, str],
               intent_source: IntentSource | None = None) -> ModelProfiles:
        state = self._mutable(expected_version)
        for profile_id in {default_id, *tasks.values()}:
            selected = self._require(state, profile_id).settings
            if self.real_only and selected.provider == "fake":
                raise ValueError("请为任务选择已连接的模型")
            if not selected.ready:
                raise ValueError("选中的模型还没有密钥，请先补齐设置")
        return self._save(replace(state, default_id=default_id, tasks=tasks,
                                  intent_source=intent_source or state.intent_source))

    async def test(self, profile_id: str, expected_version: int, capability: Capability) -> ConnectionCheck:
        state = self._mutable(expected_version)
        profile = self._require(state, profile_id)
        if capability not in profile.capabilities:
            raise ValueError("请先在这套模型中勾选要测试的能力")
        if profile.settings.provider == "fake":
            raise ValueError("离线演示不调用模型，无需测试")
        if not profile.settings.ready:
            raise ValueError("请先补齐这套模型的密钥")
        started = time.monotonic()
        try:
            await self.probe(profile.connection(), capability)
        except LLMError as error:
            return ConnectionCheck(False, str(error), code=error.code)
        elapsed = int(1000 * (time.monotonic() - started))
        version = state.version
        if capability not in profile.verified:
            checked = replace(profile, verified=(*profile.verified, capability))
            try:
                version = self._save(state.with_profile(checked)).version
            except ConflictError:
                return ConnectionCheck(True, "刚才的模型测试通过，设置已有改动，未更新标记", elapsed, version)
            except OSError:
                return ConnectionCheck(True, "测试通过，但没有保存标记，请检查设置文件的写入权限", elapsed, version)
        elif self.current().version != version:
            return ConnectionCheck(True, "刚才的模型测试通过，设置已有改动，未更新标记", elapsed, version)
        return ConnectionCheck(True, "测试通过", elapsed, version)


class ProfileClient:
    """在连接到服务商之前检查能力和估算输入量，不允许自动换用其他模型。"""

    def __init__(self, profile: ModelProfile, client: LLMClient):
        self.profile = profile
        self.client = client

    async def chat_stream(self, messages: list[LLMMessage], json_output: bool = False) -> AsyncIterator[str]:
        if "chat" not in self.profile.capabilities:
            raise LLMError("llm_unsupported", "这套模型未启用对话，请到「设置」里更换任务模型")
        limit = self.profile.input_budget
        if limit is not None and CharTokenEstimator().estimate_messages(messages) > limit:
            raise LLMError("llm_budget", f"材料超过了这套模型的 {limit} token 输入预算，已停止发送")
        async with aclosing(self.client.chat_stream(messages, json_output=json_output)) as stream:
            async for chunk in stream:
                yield chunk
