"""按实际任务一次验证一种能力。本机向量不经代理，也不接受重定向。"""

import json
import math
from contextlib import aclosing

import httpx2 as httpx

from app.config import settings
from domain.model_profiles import Capability
from domain.model_settings import ModelSettings
from domain.ports import LLMError
from infra.llm_client import OpenAILLMClient

_INVALID = "本机向量服务的返回格式不正确，请检查模型是否支持向量"


class LocalEmbeddingClient:
    def __init__(self, connection: ModelSettings):
        if connection.provider != "openai" or not connection.is_local:
            raise ValueError("向量服务只允许使用本机地址")
        self.model = connection.model
        self.base_url = connection.base_url.rstrip("/")
        self._key = connection.api_key

    async def embed(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        if any(not isinstance(t, str) or not t.strip() for t in texts):
            raise ValueError("向量材料不能为空")
        headers = {"Authorization": f"Bearer {self._key}"} if self._key else {}
        try:
            async with httpx.AsyncClient(timeout=settings.llm_read_timeout, follow_redirects=False, trust_env=False) as client:
                response = await client.post(
                    f"{self.base_url}/embeddings", json={"model": self.model, "input": texts}, headers=headers,
                )
            if response.status_code != 200:
                raise LLMError("embedding_failed", f"本机向量服务没有完成请求（{response.status_code}），请检查地址和模型")
            return _vectors(response.json(), len(texts))
        except httpx.TimeoutException:
            raise LLMError("embedding_timeout", "本机向量服务超时，请稍后重试") from None
        except httpx.HTTPError:
            raise LLMError("embedding_unreachable", "连不上本机向量服务，请检查模型是否已启动") from None
        except (AttributeError, KeyError, OverflowError, TypeError, ValueError, RecursionError):
            raise LLMError("embedding_invalid", _INVALID) from None


def _vectors(payload: object, count: int) -> list[list[float]]:
    """按输入编号复原顺序。拒绝丢项、重复、零向量、维度变化和非有限值。"""
    if not isinstance(payload, dict) or not isinstance(payload.get("data"), list) or len(payload["data"]) != count:
        raise ValueError(_INVALID)
    result: dict[int, list[float]] = {}
    size = None
    for item in payload["data"]:
        index, vector = item["index"], item["embedding"]
        if type(index) is not int or not 0 <= index < count or index in result:
            raise ValueError(_INVALID)
        if not isinstance(vector, list) or not 1 <= len(vector) <= 65_536 or size not in (None, len(vector)):
            raise ValueError(_INVALID)
        if any(type(x) not in (int, float) or not math.isfinite(x) for x in vector) or not any(vector):
            raise ValueError(_INVALID)
        size = len(vector)
        result[index] = list(map(float, vector))
    return [result[i] for i in range(count)]


async def probe_capability(connection: ModelSettings, capability: Capability) -> None:
    if capability == "embedding":
        await LocalEmbeddingClient(connection).embed(["测试向量"])
        return
    structured = capability == "structured"
    client = OpenAILLMClient(
        connection.api_key or "local", connection.model, connection.base_url,
        output_limit=min(256, connection.output_limit or 256),
        use_stream=capability == "stream" or structured and connection.use_stream, probe=True,
    )
    question = '只返回一个 JSON 对象 {"ok":true}' if structured else "只回复两个字：正常"
    chunks: list[str] = []
    async with aclosing(client.chat_stream([{"role": "user", "content": question}], json_output=structured)) as stream:
        async for chunk in stream:
            chunks.append(chunk)
    answer = "".join(chunks).strip()
    if not answer:
        raise LLMError("llm_empty", "模型没有返回内容")
    if structured:
        try:
            value = json.loads(answer)
            if not isinstance(value, dict) or list(value) != ["ok"] or value["ok"] is not True:
                raise ValueError
        except (ValueError, RecursionError):
            raise LLMError("llm_invalid", "这次没有返回要求的 JSON 结构") from None
