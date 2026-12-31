"""同一回答只保留一份 Studio 图解。计时和用量不跨并发请求。"""
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from time import perf_counter


@dataclass(frozen=True)
class IllustrationRun:
    id: str
    node_id: str
    message_id: str
    revision: str
    variant: str
    model: str
    first_ms: int | None
    total_ms: int
    output_bytes: int
    tokens: int | None
    html: str | None = None


class Meter:
    def __init__(self):
        self.start = perf_counter()
        self.first = None
        self.size = 0
        self.tokens = None

    def ms(self):
        return round((perf_counter() - self.start) * 1000)

    def result(self, key, source, model, *, html):
        return IllustrationRun(key, source.node_id, source.message_id, source.revision,
                               "studio", model,
                               self.first, self.ms(), self.size, self.tokens if self.size else 0, html)


_meter: ContextVar[Meter | None] = ContextVar("illustration_meter", default=None)


@contextmanager
def metered():
    current = Meter()
    token = _meter.set(current)
    try:
        yield current
    finally:
        _meter.reset(token)


def output(chunk: str):
    meter = _meter.get()
    if meter and chunk:
        if meter.first is None:
            meter.first = meter.ms()
        meter.size += len(chunk.encode("utf-8"))


def usage(data):
    meter = _meter.get()
    if meter and isinstance(data, dict):
        total = data.get("total_tokens")
        if type(total) is int and 0 <= total < 2**53:
            meter.tokens = total


class NoteConflict(ValueError):
    """本次步骤与当前图解、练习或已提交的请求不一致。"""
