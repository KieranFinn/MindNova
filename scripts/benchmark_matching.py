#!/usr/bin/env python3
"""合成数据上测完整 E2b 区域预览。冷、热两轮都重算全区权重，第二轮可复用向量。

backend/.venv/bin/python scripts/benchmark_matching.py [--sizes 20 200 1000] [--width 128] [--rounds 1]
"""

import argparse
import asyncio
import hashlib
import json
import platform
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
from domain.match_features import Measures, vector_texts  # noqa: E402
from domain.message import Message  # noqa: E402
from domain.node import Node  # noqa: E402
from domain.relation_search import RelationIndex  # noqa: E402
from services.discovery_service import _rank, materials  # noqa: E402
from services.vector_cache import VectorCache  # noqa: E402


def peak():
    try:
        import resource
        size = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return round(size / (1024 * 1024 if sys.platform == "darwin" else 1024), 1)
    except ImportError:
        return None


class Synthetic:
    """可重复、无语义的压力向量，批次只进内存。"""

    model, base_url = "synthetic", "in-memory"

    def __init__(self, width: int):
        self.width, self.calls = width, 0

    async def embed(self, texts: list[str]):
        self.calls += 1
        return [[byte - 127.5 for byte in hashlib.shake_256(text.encode()).digest(self.width)] for text in texts]


def build(size: int, rounds: int):
    at = datetime(2026, 1, 1)
    nodes, messages = {}, []
    for i in range(size):
        key = f"n{i:05}"
        nodes[key] = Node(key, "synthetic", None, f"传感器{i}", 0, at)
        for turn in range(rounds):
            mark = f"{key}-{turn}"
            question = f"channel{i % 31} sensor{i} sample{turn} 如何校正？"
            answer = f"每次根据 rule{i % 47} period{turn} 更新传感器 sensor{i}。"
            messages.extend((
                Message(mark + "q", key, "user", question, at, seq=2 * turn + 1),
                Message(mark + "a", key, "assistant", answer, at, seq=2 * turn + 2),
            ))
    return nodes, messages


async def measure(size: int, width: int, rounds: int):
    stop = threading.Event()
    cache, model = VectorCache(), Synthetic(width)
    nodes, messages = build(size, rounds)
    initial = materials(nodes, messages, set(nodes), stop)
    index = RelationIndex(initial.fragments)
    result = {
        "节点": size, "无序对": size * (size - 1) // 2, "片段": len(index.fragments),
        "最长倒排": max(map(len, index.postings.values())), "向量维度": width, "每节点轮数": rounds,
    }
    del initial, index
    previous = None
    for cycle in ("冷", "热"):
        before = time.perf_counter()
        data = materials(nodes, messages, set(nodes), stop)
        calls = model.calls
        vectors = await cache.get("synthetic", model, 0, vector_texts(data.features), stop)
        prepared = time.perf_counter()
        result[cycle + "合成批次"] = model.calls - calls
        result[cycle + "准备秒"] = round(prepared - before, 4)
        metrics = Measures(data.features, vectors)
        shown = _rank(data, metrics, {}, "general", None, None, 0, stop)
        result[cycle + "总秒"] = round(time.perf_counter() - before, 4)
        if previous is not None:
            assert previous == shown, "重复排序结果发生变化"
        previous = shown
        assert shown.eligible == size and shown.total <= size * 8
    result["候选"] = previous.total
    result["进程峰值MiB"] = peak()
    return result


async def main():
    parser = argparse.ArgumentParser(description="只运行本机合成数据，不连接模型")
    parser.add_argument("--sizes", nargs="+", type=int, default=[20, 200, 1000])
    parser.add_argument("--width", type=int, default=128)
    parser.add_argument("--rounds", type=int, default=1)
    options = parser.parse_args()
    print(platform.system(), platform.machine(), platform.python_version(), "冷、热两次完整 E2b 预览，合成向量，不联网")
    for size in options.sizes:
        print(json.dumps(await measure(size, options.width, options.rounds), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    asyncio.run(main())
