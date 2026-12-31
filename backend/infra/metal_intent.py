"""一个应用实例至多一个 Metal 子进程。单路推理，无服务器，不向子进程传密钥。"""
import asyncio
import json
import os
import struct
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Callable

import anyio

from domain.local_intent import InferenceUsage, LocalFailure, ReviewInterrupted, Variant
from infra.intent_weights import IntentWeights

_FAILED = "本机意图模型未能运行。聊天可照常使用。"
_PRESSURE = "可用内存不足，已释放本机意图模型。稍后再试。"


class MetalIntent:
    def __init__(self, helper: Path, weights: IntentWeights, *, idle: float = 300):
        self.helper = helper
        self.weights = weights
        self.idle = idle
        self.process: asyncio.subprocess.Process | None = None
        self.variant: Variant | None = None
        self.gate = asyncio.Lock()
        self.review: asyncio.Task | None = None
        self.queue: dict[asyncio.Future, int] = {}
        self.ticket = 0
        self.cancel_fd: int | None = None
        self.memory_gb = 4
        self.capacity = 0
        self.timer: asyncio.TimerHandle | None = None
        self.blocked_until = 0.0
        self.active = False
        self.generation = 0
        self.load_ms = 0
        self.startup_ms = 0
        self.usage: InferenceUsage | None = None
        self.can_prepare = False
        self.can_feel = False
        self.reader: str | None = None

    def stage(self) -> str:
        if self.active:
            return "loading" if not self.variant else "running"
        if self.process and self.process.returncode is None:
            return "loaded"
        return "idle"

    def _clear_timer(self):
        if self.timer:
            self.timer.cancel()
            self.timer = None

    async def _stop(self, *, force=False):
        self._clear_timer()
        if self.cancel_fd is not None:
            os.close(self.cancel_fd)
            self.cancel_fd = None
        proc, self.process = self.process, None
        self.variant = None
        self.can_prepare = False
        self.reader = None
        self.usage = None
        if not proc:
            return
        with anyio.CancelScope(shield=True):
            if proc.stdin:
                proc.stdin.close()
            if proc.returncode is None and not force:
                with suppress(TimeoutError):
                    await asyncio.wait_for(proc.wait(), 1.2)
            if proc.returncode is None:
                with suppress(ProcessLookupError):
                    proc.kill()
            await proc.wait()
            if proc.returncode == 75:
                self.blocked_until = time.monotonic() + 60

    async def unload(self):
        self.generation += 1
        for waiter in self.queue:
            if not waiter.done():
                waiter.set_result(None)
        self._clear_timer()
        if self.active and self.process and self.process.returncode is None:
            with suppress(ProcessLookupError):
                self.process.kill()
        async with self.gate:
            await self._stop()

    async def _expire(self, timer):
        async with self.gate:
            if self.timer is timer:
                await self._stop()

    def _schedule(self):
        loop = asyncio.get_running_loop()
        self.timer = timer = loop.call_later(self.idle, lambda: loop.create_task(self._expire(timer)))

    async def _read(self) -> dict:
        proc = self.process
        if not proc or not proc.stdout:
            raise LocalFailure(_FAILED)
        line = await proc.stdout.readline()
        if not line:
            if await proc.wait() == 75:
                raise LocalFailure(_PRESSURE)
            raise LocalFailure(_FAILED)
        result = json.loads(line)
        if not isinstance(result, dict):
            raise LocalFailure(_FAILED)
        return result

    async def _load(self, variant: Variant, valid: Callable[[], None], memory_gb: int):
        if self.process and (self.variant != variant or self.process.returncode is not None or memory_gb != self.memory_gb):
            await self._stop()
        if self.blocked_until > time.monotonic():
            raise LocalFailure(_PRESSURE)
        if self.process:
            return
        if not self.helper.is_file():
            raise LocalFailure("本机推理组件缺失，请更新或重新安装 Mac 应用。")
        start = time.monotonic()
        # 只交给核心已验证的同一个只读文件，无按路径二次打开的窗口。
        with self.weights.lease() as lock, await anyio.to_thread.run_sync(self.weights.checked, variant) as file:
            valid()
            fd = file.fileno()
            env = {key: os.environ[key] for key in ("HOME", "TMPDIR") if key in os.environ}
            env["PATH"] = "/usr/bin:/bin"
            cancel, self.cancel_fd = os.pipe()
            try:
                os.set_blocking(self.cancel_fd, False)
                with anyio.CancelScope(shield=True):
                    self.process = await asyncio.create_subprocess_exec(
                        str(self.helper), str(fd), str(cancel), str(memory_gb),
                        pass_fds=(fd, lock.fileno(), cancel), stdin=asyncio.subprocess.PIPE,
                        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
                        env=env, limit=32768, cwd="/",
                    )
            finally:
                os.close(cancel)
        info = await self._read()
        if (info.get("ready") is not True or info.get("device") != "Metal" or info.get("cache") != "q8_0"
                or info.get("sequences") != 1 or info.get("capacity") not in (32768, 65536, 131072)):
            raise LocalFailure(_FAILED)
        self.capacity = info["capacity"]
        self.can_prepare = info.get("readAhead") is True
        self.can_feel = info.get("feeling") is True
        self.memory_gb = memory_gb
        self.variant = variant
        self.load_ms = info["loadMs"]
        self.startup_ms = round((time.monotonic() - start) * 1000)

    async def _exchange(self, payload: dict, emit=None) -> dict:
        proc = self.process
        if not proc or not proc.stdin or self.cancel_fd is None:
            raise LocalFailure(_FAILED)
        self.ticket += 1
        buf = json.dumps(dict(payload, job=self.ticket, stream=bool(emit)), ensure_ascii=False, separators=(",", ":")).encode()
        transport_bytes = 2 * 1024 * 1024 - 2
        if len(buf) > transport_bytes:
            # 复用分词器的缩减路径，在写管道之前按完整字段重建请求。
            return {"error": "length", "allowed": transport_bytes, "actual": len(buf)}
        # 整行已提交。中止时必须读掉本次回复，下一项不能读到前一项的数据。
        proc.stdin.write(buf + b"\n")
        # 只有实际写进管道的命令才会改变核心的序列。超长请求在本地缩减时仍可正常撤销。
        self.reader = payload.get("readAhead") if payload.get("prepare") else None

        async def consume():
            while True:
                frame = await self._read()
                if "delta" not in frame:
                    return frame
                if emit:
                    emit(frame["delta"])

        reader = asyncio.create_task(consume())
        try:
            await proc.stdin.drain()
            return await asyncio.shield(reader)
        except asyncio.CancelledError:
            with anyio.CancelScope(shield=True):
                try:
                    os.write(self.cancel_fd, struct.pack("=Q", self.ticket))
                    await asyncio.wait_for(reader, 4)
                except (TimeoutError, OSError, LocalFailure, ValueError):
                    await self._stop(force=True)
            raise
        finally:
            if not reader.done():
                reader.cancel()
            elif not reader.cancelled():
                reader.exception()

    async def _send(self, request: Callable[[float], dict], valid: Callable[[], None], emit) -> tuple[dict, dict]:
        scale = 1.0
        for _ in range(5):
            valid()
            payload = await anyio.to_thread.run_sync(request, scale)
            valid()
            if payload.get("mode") == "feeling" and not self.can_feel:
                # 旧核心遇到不认识的任务会退出，连带丢掉已载入的权重。
                return {}, payload
            if payload.get("prepare"):
                # 旧核心不认识预读命令，不能把半截输入误当成完整请求。
                if not self.can_prepare or any(p < 5 for p in self.queue.values()):
                    return {}, payload
                with anyio.fail_after(10):
                    return await self._exchange(payload), payload
            # 大窗口只放宽长材料的计算时间，不让短任务失去超时保护。
            seconds = 35 + min(self.capacity, len(payload["user"].encode())) / 180
            with anyio.fail_after(seconds):
                result = await self._exchange(payload, emit)
            if result.get("error") == "length":
                scale *= max(0.08, min(0.8, 0.92 * result["allowed"] / max(result["actual"], 1)))
                continue
            if "text" not in result:
                raise LocalFailure(_FAILED)
            # 只保留最后一次耗时、词元和内存统计，不留材料或结果。
            m = result["memory"]
            self.usage = InferenceUsage(self.startup_ms, self.load_ms, result["firstMs"], result["elapsedMs"],
                                        result["input"], result["output"], m["peakResident"],
                                        m["peakFootprint"], m["peakMetal"], result["allocated"], self.capacity,
                                        result.get("reused", 0))
            obj = json.loads(result["text"])
            if not isinstance(obj, dict):
                raise LocalFailure(_FAILED)
            valid()
            return obj, payload
        raise LocalFailure("材料过长，已跳过这次预测。")

    async def prepare(self, variant, request, guard, *, key, started, **policy):
        """仅在空闲时推进一批。被其他任务取代后不再从头追读。"""
        if (self.queue or self.gate.locked() or self.reader not in (None, key)
                or started and self.reader != key):
            return {}
        result, _ = await self.predict(variant, request, guard, priority=5, **policy)
        return result

    async def discard(self, key: str):
        if self.reader != key:
            return
        async with self.gate:
            if self.reader != key:
                return
            self.reader = None
            try:
                with anyio.fail_after(4):
                    await self._exchange({"discard": True, "readAhead": key})
            except (OSError, ValueError, TimeoutError, LocalFailure):
                await self._stop(force=True)

    @asynccontextmanager
    async def _turn(self, priority: int):
        """核心只有一个可用序列，排队时同优先级按到达顺序，取消不占槽。"""
        ticket = asyncio.get_running_loop().create_future()
        self.queue[ticket] = priority
        if priority < 4 and self.review and not self.review.done() and not self.review.cancelling():
            # 只中断低优先级整理这一次解码。_exchange 会等核心交回序列，不销毁权重。
            self.review.cancel()
        if len(self.queue) == 1:
            ticket.set_result(None)
        try:
            await ticket
            async with self.gate:
                yield
        finally:
            self.queue.pop(ticket)
            if self.queue and not any(t.done() and not t.cancelled() for t in self.queue):
                live = (t for t in self.queue if not t.done())
                head = min(live, key=self.queue.get, default=None)
                if head:
                    head.set_result(None)

    async def predict(self, variant: Variant, request: Callable[[float], dict],
                      guard: Callable[[], None], *, priority=0, memory_gb=4, idle_seconds=None, emit=None) -> tuple[dict, dict]:
        generation = self.generation

        def valid():
            if generation != self.generation:
                raise LocalFailure("本机意图任务已停止。")
            guard()

        try:
            async with self._turn(priority):
                valid()
                self._clear_timer()
                self.active = True
                if idle_seconds is not None:
                    self.idle = idle_seconds
                try:
                    # 冷加载期间取消只丢弃任务。待握手完成后下一项仍能使用同一份权重。
                    with anyio.fail_after(35, shield=True):
                        await self._load(variant, valid, memory_gb)
                    await anyio.lowlevel.checkpoint()
                    if priority != 4:
                        return await self._send(request, valid, emit)
                    if any(p < priority for p in self.queue.values()):
                        raise ReviewInterrupted
                    self.review = asyncio.create_task(self._send(request, valid, emit))
                    try:
                        return await self.review
                    except asyncio.CancelledError:
                        if asyncio.current_task().cancelling():
                            raise
                        raise ReviewInterrupted from None
                    finally:
                        self.review = None
                except ReviewInterrupted:
                    raise
                except (asyncio.CancelledError, TimeoutError):
                    if not self.variant:
                        await self._stop(force=True)
                    raise
                except BaseException:
                    await self._stop(force=True)
                    raise
                finally:
                    self.active = False
                    if self.process and self.process.returncode is None:
                        self._schedule()
        except TimeoutError:
            raise LocalFailure("本机预测超时，仍可直接提问。") from None
        except (OSError, json.JSONDecodeError, KeyError, TypeError, UnicodeError):
            raise LocalFailure(_FAILED) from None
