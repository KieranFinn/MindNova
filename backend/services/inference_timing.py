"""仅记录实际执行的推理。与任务、回执和原文分离，读取明细不发起推理。"""
import asyncio
from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from time import perf_counter

from domain.local_intent import InferenceUsage, ReviewInterrupted, WEIGHTS


@dataclass
class _Run:
    node: str
    message: str | None
    label: str
    kind: str
    model: str
    started: float
    status: str = "running"
    elapsed: float | None = None
    first: float | None = None
    inference: int | None = None

    def ms(self):
        return round((perf_counter() - self.started) * 1000, 2)


class Timings:
    """数据库实例各自持有。只保留当前进程近期的数字、任务名和关联键。"""
    def __init__(self):
        self.rows: deque[_Run] = deque(maxlen=1024)


_history: ContextVar[Timings | None] = ContextVar("inference_history", default=None)
_active: ContextVar[_Run | None] = ContextVar("inference_stage", default=None)


@contextmanager
def track_calls(history: Timings):
    token = _history.set(history)
    try:
        yield
    finally:
        _history.reset(token)


def first_chunk(chunk: str):
    row = _active.get()
    if row and chunk and row.first is None:
        row.first = row.ms()


def _local_name(local):
    variant = getattr(getattr(local, "choice", None), "selected", None)
    return WEIGHTS[variant].name.removesuffix(".gguf") if variant in WEIGHTS else ""


def record_reading(node, message, local, elapsed, inference):
    """合计本轮实际预读时间，不把两批之间等待远端正文的时间计入本机推理。"""
    history = _history.get()
    if history is not None:
        history.rows.append(_Run(node, message, "回答预读", "local", _local_name(local), perf_counter(),
                                 "completed", round(elapsed, 2), inference=inference))


@contextmanager
def measure(node: str, message: str | None, label: str, *, profile=None, local=None):
    history = _history.get()
    if history is None:
        yield
        return
    if local is not None:
        kind, name = "local", _local_name(local)
    else:
        settings = getattr(profile, "settings", None)
        kind = "offline" if getattr(settings, "provider", None) == "fake" else "api"
        name = getattr(settings, "model", "")
    runtime = getattr(local, "runtime", None)
    before = getattr(runtime, "usage", None)
    row = _Run(node, message, label, kind, name, perf_counter())
    history.rows.append(row)
    token = _active.set(row)
    try:
        yield row
        row.status = "completed"
        # 串行引擎只在本次成功后更新读数。排队和加载耗时属于全程，不能当作推理耗时。
        usage = getattr(runtime, "usage", None)
        if isinstance(usage, InferenceUsage) and usage is not before:
            row.first, row.inference = usage.first_ms, usage.elapsed_ms
    except (asyncio.CancelledError, GeneratorExit, ReviewInterrupted):
        row.status = "cancelled"
        raise
    except BaseException:
        row.status = "failed"
        raise
    finally:
        row.elapsed = row.ms()
        _active.reset(token)


def visible_runs(node: str, visible: dict[str, int]) -> list[dict]:
    history = _history.get()
    if history is None:
        return []
    return [
        dict(seq=visible.get(row.message), label=row.label, kind=row.kind, model=row.model,
             elapsed_ms=row.elapsed if row.elapsed is not None else row.ms(), first_ms=row.first,
             inference_ms=row.inference, status=row.status)
        for row in history.rows if row.node == node and (row.message is None or row.message in visible)
    ]
