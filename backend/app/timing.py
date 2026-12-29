"""同库共享计时。请求派生的异步任务沿用该库的记录簿。"""
from weakref import WeakKeyDictionary

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from infra.db import get_db
from services.inference_timing import Timings, track_calls

_histories = WeakKeyDictionary()


async def record_inference(db: AsyncSession = Depends(get_db)):
    if db.bind not in _histories:
        _histories[db.bind] = Timings()
    with track_calls(_histories[db.bind]):
        yield
