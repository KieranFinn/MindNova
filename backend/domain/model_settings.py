"""模型连接设置。密钥只在这里和适配器之间流动，不进日志、不进接口响应。"""

from dataclasses import dataclass, field
from typing import Literal
from urllib.parse import urlsplit

Provider = Literal["fake", "openai"]
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def origin_of(url: str) -> str:
    """协议 + 主机 + 端口。密钥按它绑定：换了主人的地址，就拿不到原来的密钥。"""
    parts = urlsplit(url.strip())
    return f"{parts.scheme}://{parts.netloc}".lower()


@dataclass(frozen=True)
class ModelSettings:
    provider: Provider
    model: str
    base_url: str
    # repr=False：万一对象被打印或写进报错，密钥也不会跟着出去
    api_key: str | None = field(default=None, repr=False)

    def __post_init__(self):
        if self.provider not in ("fake", "openai"):
            raise ValueError("模型类型只能是离线演示或 OpenAI 兼容接口")
        if self.provider == "fake":
            return
        if not self.model.strip():
            raise ValueError("请填写模型名称")
        parts = urlsplit(self.base_url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("接口地址要以 http:// 或 https:// 开头")
        if parts.username or parts.password:
            raise ValueError("接口地址里不要带用户名或密码")
        if parts.scheme == "http" and self.api_key and not self.is_local:
            raise ValueError("密钥不会通过未加密的 http 发到别的机器，请改用 https 地址")

    @property
    def origin(self) -> str:
        return origin_of(self.base_url)

    @property
    def is_local(self) -> bool:
        return (urlsplit(self.base_url).hostname or "") in _LOCAL_HOSTS

    @property
    def ready(self) -> bool:
        """能不能真的发起请求。本机服务（例如 Ollama）不需要密钥。"""
        return self.provider == "fake" or bool(self.api_key) or self.is_local
