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


def is_local_address(url: str) -> bool:
    return urlsplit(url).hostname in _LOCAL_HOSTS


def validate_endpoint(base_url: str, api_key: str | None, *, allow_empty: bool = False) -> None:
    """查目录、试连和保存对端点与密钥使用同一套校验。"""
    if api_key is not None and (
        not isinstance(api_key, str) or not api_key.isascii() or any(not c.isprintable() for c in api_key)
    ):
        raise ValueError("密钥中有无法发送的字符")
    if not base_url and allow_empty:
        return
    try:
        parts = urlsplit(base_url)
        _ = parts.port  # 主动检查数字和有效范围
    except ValueError:
        raise ValueError("接口地址的主机或端口格式不正确") from None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("接口地址要以 http:// 或 https:// 开头")
    if parts.username is not None or parts.password is not None:
        raise ValueError("接口地址里不要带用户名或密码")
    if any(c in base_url for c in ("?", "#", "\\")) or any(c.isspace() or not c.isprintable() for c in base_url):
        raise ValueError("接口地址不能含参数、片段或空白字符")
    if parts.scheme == "http" and api_key and parts.hostname not in _LOCAL_HOSTS:
        raise ValueError("密钥不会通过未加密的 http 发到别的机器，请改用 https 地址")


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
        if self.provider != "fake" and not self.model.strip():
            raise ValueError("请填写模型名称")
        validate_endpoint(self.base_url, self.api_key, allow_empty=self.provider == "fake")

    @property
    def origin(self) -> str:
        return origin_of(self.base_url)

    @property
    def is_local(self) -> bool:
        return is_local_address(self.base_url)

    @property
    def recipient(self) -> str:
        """授权提示只显示模型和服务来源，不公开路径或凭据。"""
        return "离线演示" if self.provider == "fake" else f"{self.model} · {self.origin}"

    @property
    def ready(self) -> bool:
        """能不能真的发起请求。本机服务（例如 Ollama）不需要密钥。"""
        return self.provider == "fake" or bool(self.api_key) or self.is_local


@dataclass(frozen=True)
class ListedModel:
    """仅用于选择。目录元数据来自服务声明，不能代替能力实测。"""
    id: str
    size_bytes: int | None = None
    parameters: str | None = None
    quantization: str | None = None
    context_window: int | None = None
    cloud: bool = False
    embedding_only: bool = False
    max_output_tokens: int | None = None
    reasoning_efforts: tuple[str, ...] = ()
    default_effort: str | None = None
    can_disable_thinking: bool = False


@dataclass(frozen=True)
class ModelCatalog:
    source: Literal["ollama", "openai"]
    models: tuple[ListedModel, ...]
    partial: bool = False
