"""仅访问明确的模型目录。无推理、无重定向、无额外探测或远程错误正文回显。"""
import asyncio
import json
import re
from urllib.parse import urlsplit

from httpx2 import AsyncClient, HTTPError, Timeout, TimeoutException

from domain.model_settings import ListedModel, ModelCatalog, is_local_address
from domain.ports import LLMError

_MAX_BYTES = 2 * 1024 * 1024
_MAX_MODELS = 2048
_INVALID = "服务返回的模型列表无法识别。请核对接口地址，或手动填写模型名称。"
_EFFORTS = frozenset({"minimal", "low", "medium", "high", "xhigh", "max"})


def _number(value: object) -> int | None:
    return value if type(value) is int and 0 < value < 2**53 else None


def _label(value: object, secret: str | None, limit: int = 200) -> str | None:
    if not isinstance(value, str) or not value or len(value) > limit or not value.isprintable():
        return None
    if value.strip() != value or any(char in value for char in "<>\"\\?#"):
        return None
    if secret and (value == secret or len(secret) >= 4 and secret in value):
        return None
    return value


def _reasoning(row: dict, secret: str | None) -> tuple[tuple[str, ...], str | None]:
    """只认目录声明的档位，忽略展示文案、未知档位和未声明的默认值。"""
    if row.get("supports_reasoning") is False:
        return (), None
    nested = row.get("effort")
    effort = nested if isinstance(nested, dict) else {}
    for levels in (effort.get("supported_levels"), row.get("reasoning_supported_efforts"),
                   row.get("supported_reasoning_levels")):
        if not isinstance(levels, list):
            continue
        accepted: list[str] = []
        for entry in levels[:32]:
            level = _label(entry.get("effort") if isinstance(entry, dict) else entry, secret, 16)
            if level in _EFFORTS and level not in accepted:
                accepted.append(level)
        if accepted:
            default = effort.get("default_level", row.get("reasoning_default_effort"))
            return tuple(accepted), default if default in accepted else None
    return (), None


def _model(row: dict, secret: str | None, native: bool, url: str) -> ListedModel | None:
    identity = row.get("name") or row.get("model") if native else row.get("id")
    name = _label(identity, secret)
    if not name:
        return None
    details = row.get("details") if native else None
    if not isinstance(details, dict):
        details = {}
    capabilities = row.get("capabilities")
    vector = isinstance(capabilities, list) and "embedding" in capabilities and "completion" not in capabilities
    levels, default = ((), None) if native or vector else _reasoning(row, secret)
    # 关闭使用独立的 thinking.type。只有已验证过的服务与型号组合才开放，
    # 避免把未知来源的同名模型或只提供思考档位的 Kimi 当成可关闭。
    direct = url.lower().rstrip("/") in ("https://api.deepseek.com", "https://api.deepseek.com/v1")
    can_disable = bool(levels) and (
        (direct and name in ("deepseek-flash", "deepseek-v4-pro"))
        or (row.get("owned_by") == "workbuddy" and name == "deepseek-v4.1-flash")
    )
    return ListedModel(
        name, _number(row.get("size")) if native else None,
        _label(details.get("parameter_size"), secret, 24), _label(details.get("quantization_level"), secret, 24),
        _number(row.get("context_window")) or _number(row.get("context_length")),
        bool(row.get("remote_host") or row.get("remote_model") or re.search(r"[:-]cloud$", name, re.I)), vector,
        max_output_tokens=_number(row.get("max_output_tokens")),
        reasoning_efforts=levels, default_effort=default, can_disable_thinking=can_disable,
    )


def _parse(raw: bytes, secret: str | None, native: bool, url: str = "") -> ModelCatalog:
    try:
        body = json.loads(raw)
    except (ValueError, RecursionError):
        raise LLMError("catalog_invalid", _INVALID) from None
    rows = body.get("models" if native else "data") if isinstance(body, dict) else None
    if not isinstance(rows, list):
        raise LLMError("catalog_invalid", _INVALID)
    found: dict[str, ListedModel] = {}
    partial = bool(body.get("has_more"))
    for row in rows:
        item = _model(row, secret, native, url) if isinstance(row, dict) else None
        if not item:
            partial = True
        elif item.id not in found:
            if len(found) == _MAX_MODELS:
                partial = True
                break
            found[item.id] = item
    if rows and not found:
        raise LLMError("catalog_invalid", _INVALID)
    return ModelCatalog("ollama" if native else "openai", tuple(found.values()), partial)


def _failure(status: int) -> LLMError:
    if status in (401, 403):
        return LLMError("llm_auth_failed" if status == 401 else "llm_forbidden",
                        "服务拒绝了密钥，请检查后重试。" if status == 401 else "当前账号没有读取列表的权限，可以手动填写有权使用的型号。")
    if status in (404, 405, 501):
        return LLMError("catalog_unsupported", "此地址未提供模型列表。请检查基础地址，或手动填写模型名称。")
    if 300 <= status < 400:
        return LLMError("catalog_redirect", "服务要求跳转。请直接填写可信的最终地址。")
    if status == 429:
        return LLMError("llm_rate_limited", "读取列表过于频繁，请稍后刷新。")
    return LLMError("catalog_failed", f"获取列表失败（HTTP {status}），稍后可重试或手动填写。")


async def read_catalog(url: str, key: str | None) -> ModelCatalog:
    local = is_local_address(url)
    parsed = urlsplit(url)
    targets = [(url + "/models", False)]
    # 只在 Ollama 的本机标准入口读取附带大小和量化信息的原生目录。
    if local and parsed.port == 11434 and parsed.path == "/v1":
        targets.insert(0, (url.removesuffix("/v1") + "/api/tags", True))
    headers = {"Accept": "application/json", "Accept-Encoding": "identity"}
    if key:
        headers["Authorization"] = "Bearer " + key
    limit = 4 if local else 12
    try:
        async with asyncio.timeout(limit):
            async with AsyncClient(timeout=Timeout(limit, connect=min(5, limit)), trust_env=not local,
                                   follow_redirects=False) as client:
                for endpoint, native in targets:
                    async with client.stream("GET", endpoint, headers=headers) as response:
                        if native and response.status_code in (404, 405):
                            continue
                        if response.status_code != 200:
                            raise _failure(response.status_code)
                        if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                            raise LLMError("catalog_invalid", _INVALID)
                        buf = bytearray()
                        async for chunk in response.aiter_raw():
                            if len(buf) + len(chunk) > _MAX_BYTES:
                                raise LLMError("catalog_size", "列表超过 2 MB，请手动填写模型名称。")
                            buf.extend(chunk)
                    return await asyncio.to_thread(_parse, bytes(buf), key, native, url)
    except (TimeoutError, TimeoutException):
        raise LLMError("catalog_timeout", "读取模型列表超时，请检查服务后刷新。") from None
    except (HTTPError, OSError, ValueError, UnicodeError):
        raise LLMError("catalog_unreachable", "连不上模型服务，请核对接口地址和服务状态。") from None
    raise LLMError("catalog_invalid", _INVALID)
