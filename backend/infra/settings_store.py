"""把界面里填的模型设置存到用户主目录，而不是项目目录。

项目目录可能被同步到云盘、打包发给别人或提交到 Git，所以密钥不放在里面。
文件权限固定为仅本人可读写。
"""

import json
import os
from dataclasses import replace
from pathlib import Path

from domain.model_settings import ModelSettings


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
        stored = self._stored()
        if stored.api_key or stored.provider == "fake":
            return stored
        return replace(stored, api_key=self.environment_keys.get(stored.origin))

    def known_keys(self) -> dict[str, str]:
        stored = self._stored()
        own = {stored.origin: stored.api_key} if stored.api_key else {}
        return {**self.environment_keys, **own}

    def _stored(self) -> ModelSettings:
        # 启动时明确指定了 LLM_PROVIDER 就以它为准。
        # 自动化测试靠这一条保证永远用离线模型，不会误用本人的密钥。
        if self.locked or not self.path.is_file():
            return self.defaults
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            return ModelSettings(
                provider=data["provider"],
                model=data["model"],
                base_url=data["base_url"],
                api_key=data.get("api_key") or None,
            )
        except (OSError, ValueError, KeyError, TypeError):
            return self.defaults

    def save(self, settings: ModelSettings) -> None:
        # 来自环境变量的密钥不抄进文件：那边换了或删了，这里跟着变
        from_environment = settings.api_key == self.environment_keys.get(settings.origin)
        content = {
            "provider": settings.provider,
            "model": settings.model,
            "base_url": settings.base_url,
            "api_key": None if from_environment else settings.api_key,
        }
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary = self.path.with_name(f"{self.path.name}.{os.getpid()}.tmp")
        temporary.unlink(missing_ok=True)
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as file:
            json.dump(content, file, ensure_ascii=False)
        os.replace(temporary, self.path)


def environment_locks_model() -> bool:
    """只看真正的环境变量；.env 里写的仍然只是默认值，可以在界面里改。"""
    return bool(os.environ.get("LLM_PROVIDER"))
