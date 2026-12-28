"""不使用网络的严格样本回放。业务只看正文，模型客户端 仍要真实处理 UTF-8、SSE、状态码和结束信号。"""
import asyncio
import json
import math
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Literal

import httpx2 as httpx

from testing.recording.cassette import NoRecording, restore

Fault = Literal["connect", "timeout", "disconnect"]


@dataclass(frozen=True)
class Frame:
    data: bytes = b""
    ms: int = 0
    fault: Fault | None = None


def _content(tape: dict, text: str):
    """旧样本只保留了正文，固定切块。新版逐次复现可见增量边界和相对时间。"""
    if "chunks" not in tape:
        for at in range(0, len(text), 29):
            yield 0, text[at:at + 29]
        return
    offset = 0
    for ms, length in tape["chunks"]:
        yield ms, text[offset:offset + length]
        offset += length


def sse(tape: dict, text: str):
    def encode(data: dict) -> bytes:
        chunk = {"object": "chat.completion.chunk", "id": "recorded", "model": tape["model"], "created": 0} | data
        return ("data: " + json.dumps(chunk, ensure_ascii=False, separators=(",", ":")) + "\r\n\r\n").encode()

    def choice(delta: dict, finish=None) -> bytes:
        return encode({"choices": [{"index": 0, "delta": delta, "finish_reason": finish}]})

    yield Frame(choice({"role": "assistant"}))
    ms = 0
    for ms, piece in _content(tape, text):
        data = choice({"content": piece})
        # 有意切在第一个多字节字符的中间，使 模型客户端 走到增量解码分支。
        at = next((i + 1 for i, byte in enumerate(data) if byte >= 192), len(data))
        yield Frame(data[:at], ms)
        if at < len(data):
            yield Frame(data[at:], ms)
    if tape.get("finish"):
        yield Frame(choice({}, tape["finish"]), ms)
    if tape.get("usage"):
        usage = tape["usage"]
        yield Frame(encode({"choices": [], "usage": {**usage, "total_tokens": sum(usage.values())}}), ms)
    if tape.get("done", True):
        yield Frame(b"data: [DONE]\r\n\r\n", ms)


class Playback:
    """游标仅在指纹一致时消耗。没发完的响应不能伪装成完成。"""
    def __init__(self, tapes: list[dict], *, rate: float = 0, checkpoint: Callable | None = None):
        if not math.isfinite(rate) or rate < 0 or rate > 100:
            raise ValueError("无效的回放速度")
        self.tapes = tapes
        self.rate = rate
        self.checkpoint = checkpoint
        self.events: list[dict] = []
        self.consumed = 0
        self.misses = 0

    def fail(self, error: NoRecording):
        self.misses += 1
        self.events.append({"index": self.consumed + 1, "status": error.code})
        raise error

    def take(self, data: dict):
        if self.consumed >= len(self.tapes):
            self.fail(NoRecording("请求多于已录制次数", "cassette_miss"))
        tape = self.tapes[self.consumed]
        try:
            text = restore(tape, data)
        except NoRecording as exc:
            self.fail(exc)
        self.consumed += 1
        entry = {"index": self.consumed, "status": "open", "pieces": 0, "http": tape["status"]}
        self.events.append(entry)
        return tape, text, entry

    def summary(self) -> dict:
        return dict(externalCalls=0, planned=len(self.tapes), consumed=self.consumed, misses=self.misses,
                    unused=len(self.tapes) - self.consumed, events=self.events,
                    complete=self.consumed == len(self.tapes) and not self.misses
                    and all(x["status"] == "delivered" for x in self.events))

    async def pause(self, index: int, n: int, started: float, ms: int):
        if self.checkpoint:
            await self.checkpoint(index, n)
        if self.rate and (left := ms / self.rate / 1000 - (time.monotonic() - started)) > 0:
            await asyncio.sleep(left)


class Wire(httpx.AsyncByteStream):
    def __init__(self, deck: Playback, entry: dict, frames):
        self.deck, self.entry = deck, entry
        self.frames = iter(frames)
        self.closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        start = time.monotonic()
        for n, frame in enumerate(self.frames, 1):
            if self.closed:
                return
            await self.deck.pause(self.entry["index"], n, start, frame.ms)
            if self.closed:
                return
            if frame.fault:
                self.entry["status"] = frame.fault
                error = httpx.ReadTimeout if frame.fault == "timeout" else httpx.ReadError
                raise error("录制的读取故障")
            self.entry["pieces"] += 1
            if frame.data.strip() == b"data: [DONE]":
                self.entry["status"] = "delivered"
            yield frame.data
        self.entry["status"] = "delivered"

    async def aclose(self):
        self.closed = True
        if self.entry["status"] == "open":
            self.entry["status"] = "cancelled"


class ReplayTransport(httpx.AsyncBaseTransport):
    def __init__(self, deck: Playback, origin: str):
        self.deck, self.url = deck, origin.rstrip("/") + "/chat/completions"

    async def handle_async_request(self, request: httpx.Request):
        if request.method != "POST" or str(request.url) != self.url:
            self.deck.fail(NoRecording("接口地址不匹配", "cassette_miss"))
        try:
            data = json.loads(await request.aread())
        except (UnicodeError, ValueError):
            self.deck.fail(NoRecording("请求不符合模型协议"))
        tape, text, entry = self.deck.take(data)
        if tape.get("fault") in ("connect", "timeout"):
            entry["status"] = tape["fault"]
            error = httpx.ConnectError if tape["fault"] == "connect" else httpx.ReadTimeout
            raise error("离线模拟连接故障", request=request)
        if tape["status"] != 200:
            entry["status"] = "delivered"
            return httpx.Response(tape["status"], json={"error": {"message": "合成的供应商拒绝响应"}},
                                  headers={"retry-after": "1"})
        if not data.get("stream"):
            entry["status"] = "delivered"
            choice = {"index": 0, "finish_reason": tape["finish"], "message": {"role": "assistant", "content": text}}
            return httpx.Response(200, json={"object": "chat.completion", "model": data["model"],
                                             "id": "recorded", "created": 0, "choices": [choice]})
        frames = tape["wire"] if "wire" in tape else sse(tape, text)
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=Wire(self.deck, entry, frames))


class ReplayedClient:
    """服务层用的端口替身。只校验文本、参数与顺序，不作为协议验证的证明。"""
    def __init__(self, deck: Playback, model: str):
        self.deck, self.model = deck, model

    async def chat_stream(self, messages, json_output=False):
        from domain.ports import LLMError

        payload = {"messages": messages, "stream": True, "model": self.model}
        if json_output:
            payload["response_format"] = {"type": "json_object"}
        tape, text, entry = self.deck.take(payload)
        start = time.monotonic()
        try:
            if tape["status"] != 200:
                entry["status"] = "delivered"
                raise LLMError("llm_failed", "模型服务出错")
            for ms, piece in _content(tape, text):
                await self.deck.pause(entry["index"], entry["pieces"] + 1, start, ms)
                entry["pieces"] += 1
                if piece:
                    yield piece
            entry["status"] = "delivered"
            if not tape["finish"] or (json_output and tape["finish"] == "length"):
                raise LLMError("llm_interrupted", "录制在结束前中断")
        finally:
            if entry["status"] == "open":
                entry["status"] = "cancelled"
