"""LLM Service Layer - Abstract provider interface for multi-model support"""
import os
import httpx
import json
import hashlib
import logging
import warnings
from abc import ABC, abstractmethod
from typing import AsyncGenerator, Optional
from dotenv import load_dotenv

logger = logging.getLogger(__name__)
load_dotenv()

# Cache settings
LLM_CACHE_TTL_SECONDS = 24 * 60 * 60  # 24 hours
LLM_CACHE_ENABLED = os.getenv("LLM_CACHE_ENABLED", "true").lower() == "true"


def _get_messages_hash(model: str, messages: list[dict], session_id: str) -> str:
    """Create a hash of session_id + model + messages for cache key"""
    content = json.dumps({"session_id": session_id, "model": model, "messages": messages}, sort_keys=True)
    return hashlib.sha256(content.encode()).hexdigest()


def _get_cache_entry(session_id: str, model: str, messages_hash: str) -> Optional[str]:
    """Get cached response if exists and not expired"""
    if not LLM_CACHE_ENABLED:
        return None

    from db import get_cursor
    try:
        with get_cursor() as cursor:
            cursor.execute(
                """SELECT response FROM llm_cache
                   WHERE session_id = ? AND model = ? AND messages_hash = ?
                   AND datetime(created_at) > datetime('now', '-' || ? || ' seconds')""",
                (session_id, model, messages_hash, LLM_CACHE_TTL_SECONDS)
            )
            row = cursor.fetchone()
            if row:
                # Update last accessed
                cursor.execute(
                    """UPDATE llm_cache SET last_accessed_at = datetime('now')
                       WHERE session_id = ? AND model = ? AND messages_hash = ?""",
                    (session_id, model, messages_hash)
                )
                logger.info(f"LLM cache hit for {model}")
                return row[0]
    except Exception as e:
        logger.warning(f"LLM cache lookup failed: {e}")
    return None


def _set_cache_entry(session_id: str, model: str, messages_hash: str, response: str) -> None:
    """Store response in cache"""
    if not LLM_CACHE_ENABLED:
        return

    from db import get_cursor
    from datetime import datetime

    try:
        cache_id = hashlib.sha256(f"{session_id}:{model}:{messages_hash}".encode()).hexdigest()
        with get_cursor() as cursor:
            cursor.execute(
                """INSERT OR REPLACE INTO llm_cache (id, session_id, model, messages_hash, response, created_at, last_accessed_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (cache_id, session_id, model, messages_hash, response, datetime.utcnow().isoformat(), datetime.utcnow().isoformat())
            )
        logger.info(f"LLM cache stored for {model}")
    except Exception as e:
        logger.warning(f"LLM cache store failed: {e}")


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
        # Check for new MINIMAX_API_KEY first, fall back to COMPAT_API_KEY with warning
        key = api_key or os.getenv("MINIMAX_API_KEY", "")
        if not key:
            old_key = os.getenv("COMPAT_API_KEY", "")
            if old_key:
                warnings.warn(
                    "COMPAT_API_KEY is deprecated for MiniMax. Use MINIMAX_API_KEY instead.",
                    DeprecationWarning
                )
                logger.warning("COMPAT_API_KEY is deprecated. Please use MINIMAX_API_KEY.")
                key = old_key

        if not key:
            yield "[Error] No API key configured. Set MINIMAX_API_KEY in .env"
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


class CompatProvider(LLMProvider):
    """Official Compat API provider"""

    def __init__(self):
        self.base_url = "https://api.example.com"

    async def stream_chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None
    ) -> AsyncGenerator[str, None]:
        """Stream chat completion from official Compat API"""
        key = api_key or os.getenv("COMPAT_API_KEY", "")

        if not key:
            yield "[Error] No API key configured. Set COMPAT_API_KEY in .env"
            return

        headers = {
            "x-api-key": key,
            "Content-Type": "application/json",
            "compat-version": "2023-06-01",
            "compat-dangerous-direct-browser-access": "true",
        }

        endpoint = f"{self.base_url}/v1/messages"
        payload = {
            "model": model,
            "messages": messages,
            "stream": True,
            "max_tokens": 1024,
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
    """LLM Service with model-based provider routing"""

    # Model name prefixes for routing
    OTHER_PREFIX = "other-"
    MINIMAX_PREFIX = "MiniMax-"

    def __init__(self):
        self._minimax_provider = MiniMaxProvider()
        self._compat_provider = CompatProvider()

    def _get_provider_for_model(self, model: str) -> LLMProvider:
        """Route to the appropriate provider based on model name"""
        if model.startswith(self.OTHER_PREFIX):
            return self._compat_provider
        return self._minimax_provider

    async def stream_chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None, session_id: Optional[str] = None
    ) -> AsyncGenerator[str, None]:
        """Delegate to appropriate provider based on model, with caching"""
        # Check cache first
        messages_hash = _get_messages_hash(model, messages, session_id or "")
        cached = _get_cache_entry(session_id or "", model, messages_hash)
        if cached:
            # Yield cached response in chunks to simulate streaming
            chunk_size = 10
            for i in range(0, len(cached), chunk_size):
                yield cached[i:i + chunk_size]
            return

        # Call provider and buffer for caching
        provider = self._get_provider_for_model(model)
        full_response = ""
        async for chunk in provider.stream_chat(model, messages, api_key):
            full_response += chunk
            yield chunk

        # Store in cache after completion
        _set_cache_entry(session_id or "", model, messages_hash, full_response)

    async def chat(
        self, model: str, messages: list[dict], api_key: Optional[str] = None, session_id: Optional[str] = None
    ) -> str:
        """Delegate to appropriate provider based on model, with caching"""
        # Check cache first
        messages_hash = _get_messages_hash(model, messages, session_id or "")
        cached = _get_cache_entry(session_id or "", model, messages_hash)
        if cached:
            return cached

        # Call provider
        provider = self._get_provider_for_model(model)
        response = await provider.chat(model, messages, api_key)

        # Store in cache
        _set_cache_entry(session_id or "", model, messages_hash, response)

        return response


# Global instance
llm_service = LLMService()
