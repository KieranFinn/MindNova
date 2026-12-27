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
    output_limit: int | None = None
    use_stream: bool = True

    def __post_init__(self):
        if self.provider not in ("fake", "openai"):
            raise ValueError("模型类型只能是离线演示或 OpenAI 兼容接口")
        if not isinstance(self.model, str) or not isinstance(self.base_url, str):
            raise ValueError("模型名称和接口地址必须是文本")
        if self.api_key is not None and (
            not isinstance(self.api_key, str) or not self.api_key.isascii() or any(not c.isprintable() for c in self.api_key)
        ):
            raise ValueError("密钥中有无法发送的字符")
        if self.provider == "fake" and not self.base_url:
            return
        if self.provider != "fake" and not self.model.strip():
            raise ValueError("请填写模型名称")
        try:
            parts = urlsplit(self.base_url)
            _ = parts.port  # 主动检查数字和有效范围
        except ValueError:
            raise ValueError("接口地址的主机或端口格式不正确") from None
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("接口地址要以 http:// 或 https:// 开头")
        if parts.username is not None or parts.password is not None:
            raise ValueError("接口地址里不要带用户名或密码")
        if any(c in self.base_url for c in ("?", "#", "\\")) or any(c.isspace() for c in self.base_url):
            raise ValueError("接口地址不能含参数、片段或空白字符")
        if parts.scheme == "http" and self.api_key and not self.is_local:
            raise ValueError("密钥不会通过未加密的 http 发到别的机器，请改用 https 地址")

    @property
    def origin(self) -> str:
        return origin_of(self.base_url)

    @property
    def is_local(self) -> bool:
        return (urlsplit(self.base_url).hostname or "") in _LOCAL_HOSTS

    @property
    def recipient(self) -> str:
        """授权提示只显示模型和服务来源，不公开路径或凭据。"""
        return "离线演示" if self.provider == "fake" else f"{self.model} · {self.origin}"

    @property
    def ready(self) -> bool:
        """能不能真的发起请求。本机服务（例如 Ollama）不需要密钥。"""
        return self.provider == "fake" or bool(self.api_key) or self.is_local
