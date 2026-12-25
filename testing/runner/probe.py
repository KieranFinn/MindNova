"""装在测试引擎里的观察和故障开关。只由 engine.py 装上，正式的应用代码不认识它。

观察：每次调用模型发出去了什么、说了几段、怎么结束的；有没有想连外面。
故障：在说好的位置停住、断开、写不进去，或者整个进程当场退出。每个故障只发生指定的次数。
"""

import asyncio
import contextlib
import errno
import importlib
import ipaddress
import os
import re
import socket
import time
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Callable

from sqlalchemy.exc import OperationalError

from domain.ports import LLMClient, LLMError

MARKS = {
    "ABSTRACTION_JSON": "abstraction", "FOLLOW_UPS_JSON": "follow-ups", "KNOWLEDGE_JSON": "knowledge", "BIGBANG_JSON": "report",
    "MERGE_POINTS_JSON": "merge-points", "MERGE_JSON": "merge",
}
_MARK = re.compile(r"^([A-Z][A-Z_]*_JSON)$", re.MULTILINE)


def task_of(messages: list[dict[str, str]]) -> str:
    """从提示词的标记看出是哪一类调用。有标记却不认识的照原样写出来，不混进聊天里。"""
    system = "\n".join(item["content"] for item in messages if item["role"] == "system")
    if found := _MARK.search(system):
        return MARKS.get(found.group(1), found.group(1).lower())
    if "摘要助手" in system:
        return "summary"
    return "connection" if messages[-1]["content"] == "只回复两个字：正常" else "chat"


@dataclass
class Fault:
    point: str
    action: str
    name: str = ""
    task: str = ""
    contains: str = ""
    after: int = 0
    times: int = 1
    code: str = "llm_interrupted"
    text: str = ""


@dataclass
class Gate:
    reached: asyncio.Event = field(default_factory=asyncio.Event)
    opened: asyncio.Event = field(default_factory=asyncio.Event)


_current: ContextVar[dict[str, Any] | None] = ContextVar("current_call", default=None)


class Probe:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.blocked: list[str] = []
        self.requests: list[dict[str, Any]] = []
        self.faults: list[Fault] = []
        self.gates: dict[str, Gate] = {}

    def gate(self, name: str) -> Gate:
        return self.gates.setdefault(name, Gate())

    def arm(self, fault: Fault) -> None:
        if fault.action not in ("error", "hold", "crash", "answer") or fault.times < 1:
            raise ValueError("不认识的故障")
        self.faults.append(fault)

    def due(self, point: str, task: str = "", text: str = "", count: int = 0) -> Fault | None:
        for fault in self.faults:
            if fault.point == point and fault.times and fault.task in ("", task) and fault.contains in text and fault.after in (0, count):
                fault.times -= 1
                return fault
        return None

    async def at(self, point: str, **where: Any) -> None:
        """走到一个说好的位置。有安排就照做，没有就直接过去。"""
        fault = self.due(point, **where)
        if fault is None:
            return
        if fault.action == "crash":
            os._exit(137)
        if fault.action == "hold":
            gate = self.gate(fault.name)
            gate.reached.set()
            await gate.opened.wait()
        elif point.startswith("model."):
            raise LLMError(fault.code, fault.text or "（测试）模型在这里断开")
        else:
            raise OperationalError("（测试）写不进去", None, Exception("database is locked"))


class ObservedLLMClient:
    """包在真正的模型外面，记下每次发出去的内容。应用拿到的回答一字不差。"""

    def __init__(self, inner: LLMClient, probe: Probe):
        self.inner = inner
        self.probe = probe

    async def chat_stream(self, messages: list[Any], json_output: bool = False) -> AsyncIterator[str]:
        task = task_of(messages)
        text = messages[-1]["content"]
        call: dict[str, Any] = {
            "seq": len(self.probe.calls) + 1, "task": task, "json": json_output, "messages": [dict(item) for item in messages],
            "status": "running", "chunks": 0, "chars": 0, "code": None, "physical": 0, "started": time.monotonic(),
        }
        self.probe.calls.append(call)
        token = _current.set(call)
        try:
            await self.probe.at("model.start", task=task, text=text)
            scripted = self.probe.due("model.answer", task=task, text=text)
            source = _whole(scripted.text) if scripted else self.inner.chat_stream(messages, json_output)
            async with contextlib.aclosing(source) as stream:
                async for chunk in stream:
                    call["chunks"] += 1
                    call["chars"] += len(chunk)
                    call.setdefault("firstMs", _since(call))
                    yield chunk
                    await self.probe.at("model.chunk", task=task, text=text, count=call["chunks"])
            call["status"] = "done"
        except LLMError as error:
            call.update(status="failed", code=error.code)
            raise
        except BaseException:
            call["status"] = "cancelled"
            raise
        finally:
            call["endMs"] = _since(call)
            with contextlib.suppress(ValueError):  # 被取消时可能换了上下文
                _current.reset(token)


def _since(call: dict[str, Any]) -> float:
    return round((time.monotonic() - call["started"]) * 1000, 1)


async def _whole(text: str) -> AsyncIterator[str]:
    yield text


def observed(factory: Callable[..., LLMClient], probe: Probe) -> Callable[..., LLMClient]:
    return lambda settings: ObservedLLMClient(factory(settings), probe)


def _local(host: str) -> bool:
    if host in ("localhost", ""):
        return True
    try:
        return ipaddress.ip_address(host.split("%")[0]).is_loopback
    except ValueError:
        return False


def guard_network(probe: Probe) -> None:
    """只许连本机。应用以为自己能联网，实际一步也出不去，还会被记下来。"""
    connect, connect_ex, lookup = socket.socket.connect, socket.socket.connect_ex, socket.getaddrinfo

    def refuse(host: object) -> None:
        probe.blocked.append(str(host))
        raise OSError(errno.ENETUNREACH, "测试环境不许联网")

    def checked(self: socket.socket, address: Any) -> None:
        if self.family in (socket.AF_INET, socket.AF_INET6) and not _local(str(address[0])):
            refuse(address[0])

    def guarded(self: socket.socket, address: Any) -> None:
        checked(self, address)
        return connect(self, address)

    def guarded_ex(self: socket.socket, address: Any) -> int:
        checked(self, address)
        return connect_ex(self, address)

    def guarded_lookup(host: Any, *args: Any, **kwargs: Any) -> Any:
        name = host.decode() if isinstance(host, bytes) else host
        if name is not None and not _local(name):
            refuse(name)
        return lookup(host, *args, **kwargs)

    socket.socket.connect, socket.socket.connect_ex = guarded, guarded_ex  # type: ignore[method-assign]
    socket.getaddrinfo = guarded_lookup


def count_requests(probe: Probe) -> None:
    """真正发出去的 HTTP 请求。一次逻辑调用可能因为换参数而发两次，两次都算。"""
    for name in ("httpx", "httpx2"):  # 模型客户端用哪个，跟着它的版本走
        with contextlib.suppress(ImportError):
            _count(importlib.import_module(name).AsyncClient, probe)


def _count(client: Any, probe: Probe) -> None:
    send = client.send

    async def counted(self: Any, request: Any, **kwargs: Any) -> Any:
        call = _current.get()
        if call is not None:
            call["physical"] += 1
        entry: dict[str, Any] = {
            "call": call and call["seq"], "method": request.method, "path": request.url.path, "status": None,
            "origin": f"{request.url.scheme}://{request.url.netloc.decode()}",
        }
        probe.requests.append(entry)
        response = await send(self, request, **kwargs)
        entry["status"] = response.status_code
        return response

    client.send = counted


def watch_writes(probe: Probe) -> None:
    """数据库写入前后的几个位置，给故障用。"""
    from infra.repositories import HistoryRepository, MessageRepository
    from infra.unit_of_work import SQLAlchemyUnitOfWork

    commit, append, save = SQLAlchemyUnitOfWork.commit, HistoryRepository.append, MessageRepository.save

    async def watched_commit(self: Any) -> None:
        await probe.at("db.commit")
        await commit(self)
        await probe.at("db.committed")

    async def watched_append(self: Any, steps: list[Any]) -> None:
        for step in steps:
            await probe.at("db.history", task=step.kind)
        await append(self, steps)

    async def watched_save(self: Any, message: Any) -> Any:
        await probe.at("db.message", task=message.role, text=message.content)
        return await save(self, message)

    SQLAlchemyUnitOfWork.commit = watched_commit  # type: ignore[method-assign]
    HistoryRepository.append = watched_append  # type: ignore[method-assign]
    MessageRepository.save = watched_save  # type: ignore[method-assign]
