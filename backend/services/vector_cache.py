"""只保留一段时间的本机向量。不存原文，不把不同模型、维数或版本混在一起。"""

import asyncio
import hashlib
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Callable

from domain.matching import VERSION, Vector, unit_vector
from domain.ports import EmbeddingClient, LLMError
from domain.relation_search import Stopped
from services.tokens import CharTokenEstimator

Space = tuple[str, str, str, str, int]  # 区域、地址、型号、算法、配置版本
Key = tuple[Space, int, bytes]


@dataclass(slots=True)
class _Value:
    vector: Vector
    expires: float


class VectorCache:
    def __init__(self, limit: int = 1_500_000, clock: Callable[[], float] = time.monotonic):
        self.cache: OrderedDict[Key, _Value] = OrderedDict()
        self.clock = clock
        self.limit, self.used = limit, 0  # 分量数量上限，而非条目数
        self.lock = threading.RLock()
        self.active: dict[str, set[object]] = {}

    def discard(self, region: str) -> None:
        with self.lock:
            # 删除区域时让尚在等待本机模型的请求也失效，迟到的结果不能重新填满缓存。
            self.active.pop(region, None)
            for key in list(self.cache):
                if key[0][0] == region:
                    self.used -= len(self.cache.pop(key).vector)

    def _read(self, space: Space, hashes: dict[str, bytes]) -> tuple[dict[str, Vector], int | None]:
        found: dict[str, Vector] = {}
        with self.lock:
            now = self.clock()
            for key in list(self.cache):
                if self.cache[key].expires < now:
                    self.used -= len(self.cache.pop(key).vector)
            size = next((key[1] for key in reversed(self.cache) if key[0] == space), None)
            if size:
                for text, digest in hashes.items():
                    key = space, size, digest
                    if key in self.cache:
                        found[text] = self.cache[key].vector
                        self.cache.move_to_end(key)
        return found, size

    def _add(self, key: Key, vector: Vector) -> None:
        with self.lock:
            if key in self.cache:
                self.cache.move_to_end(key)
                return
            self.cache[key] = _Value(vector, self.clock() + 15 * 60)
            self.used += len(vector)
            while self.used > self.limit or len(self.cache) > 8192:
                self.used -= len(self.cache.popitem(last=False)[1].vector)

    async def get(
        self, region: str, client: EmbeddingClient, version: int, texts: list[str], stopped: threading.Event,
        input_budget: int | None = None,
    ) -> dict[str, Vector]:
        space = (region, client.base_url, client.model, VERSION, version)
        ticket = object()
        with self.lock:
            self.active.setdefault(region, set()).add(ticket)
        try:
            return await self._fetch(space, client, texts, stopped, input_budget, ticket)
        finally:
            with self.lock:
                if tickets := self.active.get(region):
                    tickets.discard(ticket)
                    if not tickets:
                        self.active.pop(region)

    async def _fetch(
        self, space: Space, client: EmbeddingClient, texts: list[str], stopped: threading.Event,
        input_budget: int | None, ticket: object,
    ) -> dict[str, Vector]:
        hashes = {text: hashlib.sha256(text.encode()).digest() for text in texts}
        found, size = self._read(space, hashes)
        missing = [text for text in hashes if text not in found]
        if input_budget and any(CharTokenEstimator().estimate(text) > input_budget for text in missing):
            raise LLMError("embedding_budget", "有片段超过了向量模型的输入预算")
        for start in range(0, len(missing), 16):
            batch = missing[start:start + 16]
            vectors = await _embed(client, batch, stopped)
            try:
                for text, values in zip(batch, vectors, strict=True):
                    vector = unit_vector(values)
                    if size is not None and len(vector) != size:
                        raise ValueError("维度改变")
                    size = len(vector)
                    found[text] = vector
                    with self.lock:
                        if ticket not in self.active.get(space[0], ()):
                            raise LLMError("embedding_changed", "区域或模型已发生变化，已停止分析")
                        self._add((space, size, hashes[text]), vector)
            except (TypeError, ValueError, OverflowError):
                self.discard(space[0])
                raise LLMError("embedding_changed", "本机向量的维度或格式发生变化，请检查模型") from None
        return found


async def _embed(client: EmbeddingClient, batch: list[str], stopped: threading.Event) -> list[list[float]]:
    if stopped.is_set():
        raise Stopped
    task = asyncio.create_task(client.embed(batch))
    try:
        while not task.done():
            await asyncio.wait([task], timeout=.1)
            if stopped.is_set():
                raise Stopped
        return task.result()
    finally:
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


embeddings = VectorCache()
