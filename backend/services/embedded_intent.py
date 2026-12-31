"""窗口内共享一份意图引擎。只有显式选择原任务模型，才允许重新交给原连接。"""
import asyncio
from dataclasses import replace
from typing import BinaryIO, Callable, Protocol
from uuid import uuid4

import anyio

from domain.local_intent import WEIGHTS, Choice, Command, InferenceUsage, LocalFailure, LocalState, ReviewInterrupted, Variant, WeightState
from services.errors import ConflictError
from services.local_prompt import LocalPrompt, grounded_capsule

_CHANGED = "意图模型已变更，请重新打开设置。"
_DISK = "无法访问本机模型，请检查磁盘空间或文件权限。"


class Storage(Protocol):
    def read(self) -> Choice: ...
    def write(self, choice: Choice) -> None: ...
    def state(self, variant: Variant) -> WeightState: ...
    def remove(self, variant: Variant) -> None: ...
    def checked(self, variant: Variant) -> BinaryIO: ...
    async def install(self, variant: Variant, checking: Callable[[], None]) -> None: ...


class Runtime(Protocol):
    usage: InferenceUsage | None
    generation: int
    def stage(self) -> str: ...
    async def unload(self) -> None: ...
    async def prepare(self, variant, request, guard, *, key, started, **policy) -> dict: ...
    async def discard(self, key: str) -> None: ...
    async def predict(self, variant: Variant, request: Callable[[float], dict],
                      guard: Callable[[], None], **policy) -> tuple[dict, dict]: ...


class EmbeddedIntent:
    def __init__(self, store: Storage, runtime: Runtime):
        self.store = store
        self.runtime = runtime
        self.download: asyncio.Task | None = None
        self.target: Variant | None = None
        self.verifying = False
        self.problem: str | None = None
        self.actions = asyncio.Lock()
        self.closed = False
        self.invalid = False
        try:
            self.choice = store.read()
        except LocalFailure as exc:
            # 偏好损坏时禁止无意切回可能联网的模型。修复必须是用户的显式操作。
            self.choice = Choice("Q4_K_M", uuid4().hex)
            self.invalid = True
            self.problem = str(exc)

    def status(self) -> LocalState:
        choices = tuple(self.store.state(key) for key in WEIGHTS)
        stage = self.runtime.stage()
        if self.target:
            stage = "verifying" if self.verifying else "downloading"
        usage = self.runtime.usage if stage in ("loaded", "running") else None
        return LocalState(self.choice.selected, self.choice.revision, choices, stage, self.target, self.problem,
                          usage, self.invalid)

    def check(self, revision: str | None) -> Variant | None:
        if self.closed or self.choice.revision != revision:
            raise ConflictError(_CHANGED)
        if self.invalid:
            raise ConflictError("意图偏好无法读取，已暂停预测。请重新选择模型。")
        return self.choice.selected

    async def predict(self, prompt: LocalPrompt, revision: str | None, guard: Callable[[], None], emit=None) -> tuple[dict, bool]:
        variant = self.check(revision)
        if not variant or not self.store.state(variant).installed:
            raise ConflictError("本地意图模型尚未就绪。可以直接提问，预测不会转到其他模型。")

        def current():
            self.check(revision)
            guard()

        try:
            plan = prompt.plan
            priority = (1 if prompt.mode == "chat" else 2) if plan.automatic else 0
            scale_at_split = None

            def request(scale):
                # 核心实际分词后可能否决预估。尚未解码时先拆分，保留原始补全材料。
                nonlocal scale_at_split
                if prompt.review and scale < 1:
                    scale_at_split = scale_at_split or scale
                    return replace(prompt, review=None).request(scale / scale_at_split)
                return prompt.request(scale)

            data, sent = await self.runtime.predict(variant, request, current, priority=priority,
                                                    memory_gb=plan.memory_gb, idle_seconds=plan.idle_seconds, emit=emit)
            self.check(revision)
            if not self.target:
                self.problem = None
            # 本机语法用 null 表示主动留空。缺字段仍交给逐项校验。
            if "branches" in data and data["branches"] is None:
                data["branches"] = []
            if "review" in sent and prompt.review:
                if prompt.review.initial_state and isinstance(data.get("note"), dict):
                    # 首问只有一次判断。尚缺材料的请求也不能凭空记作已取得进展。
                    data["note"]["drift"] = {"继续":"主线", "结束":"闲聊"}.get(data.get("state"), "不确定")
            if data.get("state") in ("结束", "待补充"):
                return {"completion": None, "first": None, "branches": [],
                        **({"note": data["note"]} if "note" in data else {})}, False
            return data, prompt.allow_capsule and grounded_capsule(data, sent)
        except LocalFailure as exc:
            if self.choice.revision == revision and not self.target:
                self.problem = str(exc)
            raise ConflictError(str(exc)) from None

    async def prepare(self, prompt: LocalPrompt, revision: str, generation: int, started: bool,
                      finished: Callable[[], bool]):
        def current():
            # 冷加载或分词期间回答已经结束。保留已加载权重，让正式推理直接接手。
            if finished():
                raise ReviewInterrupted
            variant = self.check(revision)
            if (not variant or self.target or self.runtime.generation != generation
                    or not self.store.state(variant).installed):
                raise ConflictError("本次预读已失效")
            return variant

        return await self.runtime.prepare(
            current(), lambda scale: prompt.request(scale, preparing=True), current,
            key=prompt.read_id, started=started, memory_gb=prompt.plan.memory_gb, idle_seconds=prompt.plan.idle_seconds,
        )

    async def predict_drift(self, request, revision: str, memory_gb: int, idle_seconds: int) -> dict:
        """短判别排在后台笔记前，和输入框共用一份本机模型。"""
        return await self.understand(request, revision, memory_gb, idle_seconds, priority=3)

    async def predict_feeling(self, request, revision: str, memory_gb: int, idle_seconds: int) -> dict:
        """只为桌宠服务，和后台笔记同级，不打断任何正事。"""
        return await self.understand(request, revision, memory_gb, idle_seconds)

    async def practice(self, request: Callable[[float], dict], revision: str, memory_gb: int, idle_seconds: int) -> dict:
        return await self.understand(request, revision, memory_gb, idle_seconds, priority=3)

    async def understand(self, request: Callable[[float], dict], revision: str, memory_gb: int, idle_seconds: int,
                         *, priority: int = 4) -> dict:
        def current():
            variant = self.check(revision)
            if not variant or self.target or not self.store.state(variant).installed:
                raise ConflictError("本地模型未就绪，保留原有结果。")
            return variant

        try:
            data, _ = await self.runtime.predict(current(), request, current, priority=priority,
                                                 memory_gb=memory_gb, idle_seconds=idle_seconds)
            current()
            return data
        except LocalFailure as exc:
            raise ConflictError(str(exc)) from None

    def _choose(self, selected: Variant | None):
        choice = Choice(selected, uuid4().hex)
        self.store.write(choice)
        self.choice = choice
        self.invalid = False

    async def _install(self, variant: Variant, existing: bool):
        def checking():
            self.verifying = True

        try:
            if existing:
                checking()
                with await anyio.to_thread.run_sync(self.store.checked, variant):
                    pass
            else:
                await self.store.install(variant, checking)
            self._choose(variant)
            await self.runtime.unload()
        except LocalFailure as exc:
            self.problem = str(exc)
        except OSError:
            self.problem = _DISK
        except Exception:
            self.problem = "本机模型安装未完成，请重试。"
        finally:
            self.target = None
            self.verifying = False

    async def _pause(self):
        if self.download and not self.download.done():
            self.download.cancel()
            try:
                await self.download
            except asyncio.CancelledError:
                pass
        self.target = None
        self.verifying = False

    async def manage(self, command: Command, variant: Variant | None, revision: str | None) -> LocalState:
        async with self.actions:
            if self.closed or self.choice.revision != revision:
                raise ConflictError(_CHANGED)
            if (command in ("install", "use", "remove")) != bool(variant):
                raise ConflictError("请核对选择的模型。")
            if self.target and command != "pause":
                raise ConflictError("请先暂停或等待当前下载。")
            try:
                if command == "pause":
                    await self._pause()
                elif command == "unload":
                    await self.runtime.unload()
                elif command == "configured":
                    self._choose(None)
                    await self.runtime.unload()
                    self.problem = None
                elif command == "remove":
                    if variant == self.choice.selected:
                        self._choose(variant)
                        await self.runtime.unload()
                    self.store.remove(variant)
                    self.problem = None
                else:
                    installed = self.store.state(variant).installed
                    if command == "use" and not installed:
                        raise ConflictError("模型不存在，请先下载。")
                    # 初选本机即停用远端预测。替换时保持现有本地版本直到新文件校验通过。
                    if not self.choice.selected:
                        self._choose(variant)
                    self.target, self.problem = variant, None
                    self.verifying = installed
                    self.download = asyncio.create_task(self._install(variant, installed))
            except (LocalFailure, OSError) as exc:
                raise ConflictError(str(exc) if isinstance(exc, LocalFailure) else _DISK) from None
            return self.status()

    async def close(self):
        async with self.actions:
            self.closed = True
            await self._pause()
            await self.runtime.unload()
