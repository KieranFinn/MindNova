"""对话快捷设置只采纳本次配置实际读到的型号与档位。保存和发送均不隐式查目录。"""
import hashlib
import secrets
import time
from dataclasses import replace

from domain.model_profiles import ChatChoice, ModelProfile, ModelProfiles
from domain.model_settings import ModelCatalog
from services.errors import ConflictError

# 单用户引擎同一时间只有一个对话连接。按版本、模板和地址核对，目录不落盘。
_session = secrets.token_bytes(32)
_last: tuple[tuple[int, str, str, bytes], float, ModelCatalog] | None = None


def _identity(state: ModelProfiles) -> tuple[int, str, str, bytes]:
    profile = state.chat_template
    marker = hashlib.blake2b((profile.settings.api_key or "").encode(), key=_session, digest_size=16).digest()
    return state.version, profile.id, profile.settings.base_url, marker


def remember(state: ModelProfiles, catalog: ModelCatalog) -> None:
    global _last
    _last = _identity(state), time.monotonic(), catalog


def _catalog(state: ModelProfiles) -> ModelCatalog | None:
    snapshot = _last
    if snapshot and snapshot[0] == _identity(state) and time.monotonic() - snapshot[1] < 600:
        return snapshot[2]
    return None


def select(state: ModelProfiles, profile: ModelProfile, change: dict) -> ModelProfiles:
    if profile.settings.provider != "openai" or not profile.settings.ready or "chat" not in profile.capabilities:
        raise ValueError("请选择已连接并支持对话的模板")
    if profile.id != state.chat_template.id:
        if change:
            raise ValueError("请先切换连接，再选择型号或调整对话偏好")
        tasks = dict(state.tasks)
        if profile.id == state.default_id:
            tasks.pop("chat", None)
        else:
            tasks["chat"] = profile.id
        return replace(state, tasks=tasks)
    window = change.get("context_window")
    name = change.get("model", state.chat.settings.model)
    if not name:
        raise ValueError("请选择对话型号")
    catalog = _catalog(state)
    row = next((m for m in catalog.models if m.id == name), None) if catalog else None
    if row and row.embedding_only:
        raise ValueError("向量型号不支持对话")
    needs_row = "model" in change and name != profile.settings.model or change.get("effort") is not None
    if needs_row and not row:
        raise ConflictError("请刷新当前连接的模型列表再选择", "catalog_changed")
    if window is not None and (not row or row.context_window != window):
        raise ConflictError("模型窗口已变化，请刷新目录后重选", "catalog_changed")
    previous = next((c for c in profile.chat_choices if c.model == name), ChatChoice(name))
    choice = replace(previous, effort=change.get("effort", previous.effort),
                     input_budget=change.get("input_budget", previous.input_budget),
                     max_output_tokens=row.max_output_tokens if row else previous.max_output_tokens,
                     context_window=row.context_window if row and row.context_window else previous.context_window)
    if row and choice.effort is not None:
        allowed = row.can_disable_thinking if choice.effort == "none" else choice.effort in row.reasoning_efforts
        if not allowed:
            if "effort" in change:
                raise ValueError("当前型号不支持这个思考程度")
            choice = replace(choice, effort=None)
    if choice.max_output_tokens and (profile.output_limit or 0) > choice.max_output_tokens:
        raise ValueError("模板的输出上限超过模型限制，请先在模型模板中调整")
    others = tuple(c for c in profile.chat_choices if c.model != name)
    updated = replace(profile, chat_choices=(choice, *others[:63]))
    available = updated.available_input()
    if available is not None:
        if available < 128:
            raise ValueError("模型窗口不足，请先调低模板的输出上限")
        if choice.input_budget and choice.input_budget > available:
            if "input_budget" in change:
                raise ValueError("输入预算超出模型窗口，请为回答预留空间")
            updated = replace(updated, chat_choices=(replace(choice, input_budget=None), *others[:63]))
    return state.with_profile(updated)
