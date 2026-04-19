"""LLM Service Layer - Abstract provider interface for multi-model support"""
import os
import httpx
import json
import logging
from abc import ABC, abstractmethod
from typing import AsyncGenerator, Optional
from dotenv import load_dotenv

logger = logging.getLogger(__name__)
load_dotenv()


class LLMProvider(ABC):
    """Abstract LLM provider interface"""

    @abstractmethod
    async def stream_chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None
    ) -> AsyncGenerator[str, None]:
        """Stream chat completion"""
        pass

    @abstractmethod
    async def chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None
    ) -> str:
        """Non-streaming chat completion"""
        pass


class MiniMaxProvider(LLMProvider):
    """MiniMax Compat API provider"""

    def __init__(self):
        self.base_url = os.getenv("COMPAT_BASE_URL", "https://api.minimaxi.com/compat")

    async def stream_chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None
    ) -> AsyncGenerator[str, None]:
        """Stream chat completion from MiniMax Compat API"""
        key = api_key or os.getenv("COMPAT_API_KEY", "")

        if not key:
            yield "[Error] No API key configured. Set COMPAT_API_KEY in .env"
            return

        headers = {
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "compat-version": "2023-06-01",
        }

        endpoint = f"{self.base_url}/v1/messages"
        payload = {
            "model": model,
            "messages": messages,
            "stream": True,
            "max_tokens": 4096,
        }

        async with httpx.AsyncClient(timeout=120.0) as client:
            async with client.stream(
                "POST", endpoint, headers=headers, json=payload
            ) as response:
                if response.status_code != 200:
                    error_text = await response.aread()
                    yield f"[Error {response.status_code}] {error_text.decode()}"
                    return

                async for line in response.aiter_lines():
                    if line.startswith("data: "):
                        data = line[6:]
                        if data == "[DONE]":
                            break
                        try:
                            chunk = json.loads(data)
                            type_ = chunk.get("type", "")
                            if type_ == "content_block_delta":
                                delta = chunk.get("delta", {})
                                if delta.get("type") == "text_delta":
                                    yield delta.get("text", "")
                            elif type_ == "message_delta":
                                pass
                        except json.JSONDecodeError:
                            pass
                        except Exception as e:
                            logger.warning(f"Stream processing error: {e}")

    async def chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None
    ) -> str:
        """Non-streaming chat completion"""
        full_response = ""
        async for chunk in self.stream_chat(model, messages, api_key):
            full_response += chunk
        return full_response


class LLMService:
    """LLM Service with pluggable provider"""

    def __init__(self, provider: Optional[LLMProvider] = None):
        self._provider = provider or MiniMaxProvider()

    def set_provider(self, provider: LLMProvider):
        """Switch LLM provider at runtime"""
        self._provider = provider

    async def stream_chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None
    ) -> AsyncGenerator[str, None]:
        """Delegate to current provider"""
        async for chunk in self._provider.stream_chat(model, messages, api_key):
            yield chunk

    async def chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None
    ) -> str:
        """Delegate to current provider"""
        return await self._provider.chat(model, messages, api_key)

    async def stream_chat_with_fallback(
        self,
        model: str,
        messages: list[dict],
        fallback_models: list[str] = None,
        api_key: Optional[str] = None,
    ) -> AsyncGenerator[str, None]:
        """Try primary model, fall back to alternatives on error"""
        models = [model] + (fallback_models or [])

        for attempt_model in models:
            try:
                async for chunk in self.stream_chat(attempt_model, messages, api_key):
                    yield chunk
                return
            except Exception as e:
                if attempt_model == models[-1]:
                    yield f"[Error] All models failed: {e}"
                else:
                    logger.warning(f"Model {attempt_model} failed, trying next...")


# Global instance
llm_service = LLMService()
