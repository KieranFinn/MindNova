"""无工作时休眠。处理的是本机原句摘录，不持有模型、密钥或用户会话。"""
import asyncio
import logging
from contextlib import asynccontextmanager, suppress

from domain.cards import excerpts
from infra.db import AsyncSessionLocal
from infra.repositories.work import WorkRepository


_signal: asyncio.Event | None = None
_log = logging.getLogger(__name__)


async def notify(_):
    if _signal:
        _signal.set()


async def _one():
    async with AsyncSessionLocal() as db:
        task = await WorkRepository(db).claim()
        if task is None:
            return False
        await db.commit()
    try:
        async with AsyncSessionLocal() as db:
            data = await WorkRepository(db).material(task)
        candidates, before = [], []
        if data:
            text, cards = data
            before = [(c.id, c.version) for c in cards]
            candidates = await asyncio.to_thread(excerpts, text, task.message_id, task.revision, cards)
        async with AsyncSessionLocal() as db:
            await WorkRepository(db).finish(task, candidates, before)
            await db.commit()
    except Exception:
        _log.warning("本机摘录已中止，保留有限次数的恢复机会。")
        async with AsyncSessionLocal() as db:
            await WorkRepository(db).interrupted(task)
            await db.commit()
        await asyncio.sleep(task.attempt)
    return True


async def _drain(signal):
    signal.set()
    while True:
        await signal.wait()
        signal.clear()
        try:
            await asyncio.sleep(.25)
            while await _one():
                await asyncio.sleep(.15)
        except Exception:
            _log.warning("本机整理暂不可用，下次收到回答时继续。")


@asynccontextmanager
async def local_work():
    global _signal
    _signal = asyncio.Event()
    worker = asyncio.create_task(_drain(_signal))
    try:
        yield
    finally:
        _signal = None
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker
