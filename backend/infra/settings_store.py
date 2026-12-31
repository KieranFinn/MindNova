"""模型配置只进本机的私有文件。读取旧单连接配置不改盘，第一次保存时再一起升级。"""

import json
import os
import tempfile
from dataclasses import asdict, replace
from pathlib import Path
from threading import RLock

from domain.model_profiles import ChatChoice, ModelProfile, ModelProfiles
from domain.model_settings import ModelSettings
from domain.ports import ProfileVersionError

# 引擎会为每个请求装配一份 store。检查版本与替换文件在所有实例间互斥。
_WRITE = RLock()


class FileModelSettingsStore:
    def __init__(
        self,
        path: Path,
        defaults: ModelSettings,
        locked: bool = False,
        environment_keys: dict[str, str] | None = None,
    ):
        self.path = path
        self.defaults = defaults
        self.locked = locked
        self.environment_keys = environment_keys or {}

    def locked_by_environment(self) -> bool:
        return self.locked

    def load(self) -> ModelSettings:
        return self.load_profiles().chat.settings

    def known_keys(self) -> dict[str, str]:
        """只给当前对话模板复用自己的密钥。不同模板即使同一服务商也可以属于不同账号。"""
        stored = self.load()
        own = {stored.origin: stored.api_key} if stored.api_key else {}
        return {**self.environment_keys, **own}

    def environment_key(self, origin: str) -> str | None:
        return self.environment_keys.get(origin)

    def _settings(self, raw: dict) -> ModelSettings:
        stored = ModelSettings(
            provider=raw["provider"],
            model=raw["model"],
            base_url=raw["base_url"],
            api_key=raw.get("api_key") or None,
        )
        return self._bound(stored)

    def _bound(self, stored: ModelSettings) -> ModelSettings:
        if stored.api_key or stored.provider == "fake":
            return stored
        return replace(stored, api_key=self.environment_keys.get(stored.origin))

    def _profile(self, raw: dict) -> ModelProfile:
        # 旧版的测试可能只靠提示词，不能证明服务接受 JSON 参数。
        verified = tuple(c for c in raw.get("verified", ()) if c != "structured" or raw.get("json_object_tested") is True)
        return ModelProfile(
            raw["id"], raw["name"], self._settings(raw), raw.get("input_budget"), raw.get("output_limit"),
            tuple(raw["capabilities"]), verified,
            tuple(ChatChoice(**item) for item in raw.get("chat_choices", ())),
        )

    def load_profiles(self) -> ModelProfiles:
        # LLM_PROVIDER 显式指定时完全不打开文件，连第二套模型的信息都不读。
        if self.locked or not self.path.is_file():
            return ModelProfiles.single(self._bound(self.defaults), locked=self.locked)
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if "schema" not in raw and "profiles" not in raw:
                return ModelProfiles.single(self._settings(raw))
            if raw["schema"] != 2:
                raise ValueError("不认识的设置版本")
            # 旧版任务分配可能仍有知识卡。仅在内存中过滤，不重写凭据和其他任务。
            raw["tasks"].pop("knowledge", None)
            return ModelProfiles(
                tuple(self._profile(item) for item in raw["profiles"]),
                raw["default_id"], raw["tasks"], raw["version"],
                intent_source=raw.get("intent_source"),
            )
        except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
            # 不因损坏或版本太新自动改用另一家在线服务，也不覆盖原件。
            offline = replace(self.defaults, provider="fake", api_key=None)
            return ModelProfiles.single(offline, locked=True, problem="模型设置文件无法读取，已暂停联网。请先检查或恢复原文件")

    def save(self, settings: ModelSettings, expected_version: int | None = None) -> None:
        """原来的单连接入口只编辑当前对话模型。切回离线时停掉所有任务的外发。"""
        with _WRITE:
            profiles = self.load_profiles()
            if expected_version is not None and profiles.version != expected_version:
                raise ProfileVersionError("配置改变了，请重新打开设置")
            old = profiles.chat_template
            if settings.provider == "fake":
                profiles = replace(profiles, default_id=old.id, tasks={})
                new = ModelProfile(old.id, old.name, settings, old.input_budget, old.output_limit)
            elif settings == profiles.chat.settings:
                new = old
            else:
                new = replace(old, settings=settings, verified=(), chat_choices=())
            self.save_profiles(profiles.with_profile(new))

    def _encode(self, profile: ModelProfile) -> dict:
        settings = profile.settings
        # 环境变量的密钥不抄进文件。修改或去掉环境变量，下一次读取就生效。
        from_environment = settings.api_key == self.environment_keys.get(settings.origin)
        return {
            "id": profile.id, "name": profile.name,
            "provider": settings.provider, "model": settings.model, "base_url": settings.base_url,
            "api_key": None if from_environment else settings.api_key,
            "input_budget": profile.input_budget, "output_limit": profile.output_limit,
            "capabilities": profile.capabilities, "verified": profile.verified,
            "json_object_tested": "structured" in profile.verified,
            **({"chat_choices": [asdict(c) for c in profile.chat_choices]} if profile.chat_choices else {}),
        }

    def save_profiles(self, profiles: ModelProfiles) -> ModelProfiles:
        with _WRITE:
            current = self.load_profiles()
            if current.locked or current.version != profiles.version:
                raise ProfileVersionError("配置改变了，请重新打开设置")
            updated = replace(profiles, version=profiles.version + 1)
            self._write({
                "schema": 2, "version": updated.version,
                "profiles": [self._encode(profile) for profile in updated.profiles],
                "default_id": updated.default_id, "tasks": dict(updated.tasks),
                **({"intent_source": updated.intent_source} if updated.intent_source else {}),
            })
            return updated

    def _write(self, content: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd, temporary = tempfile.mkstemp(dir=self.path.parent, prefix=f".{self.path.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as output:
                json.dump(content, output, ensure_ascii=False)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, self.path)
        finally:
            Path(temporary).unlink(missing_ok=True)


def environment_locks_model() -> bool:
    """只看真正的环境变量；.env 里写的仍然只是默认值，可以在界面里改。"""
    return bool(os.environ.get("LLM_PROVIDER"))
