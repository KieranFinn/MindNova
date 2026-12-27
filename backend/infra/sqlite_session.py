"""SQLite 操作交给后台线程后，让驱动完成交接，再把停止信号传回业务层。"""

from functools import wraps
from typing import Awaitable, Callable, ParamSpec, TypeVar

from anyio import CancelScope
from anyio.lowlevel import checkpoint_if_cancelled
from sqlalchemy.ext.asyncio import AsyncSession

P = ParamSpec("P")
T = TypeVar("T")


def _statement(method: Callable[P, Awaitable[T]]) -> Callable[P, Awaitable[T]]:
    @wraps(method)
    async def run(*args: P.args, **kwargs: P.kwargs) -> T:
        await checkpoint_if_cancelled()
        # AnyIO 在每次 await 时都可能再次取消。中途打断会让驱动在关闭连接时又被强制停止。
        with CancelScope(shield=True):
            result = await method(*args, **kwargs)
        # 查询途中收到的停止在这里交付，不能继续运行后续操作或向模型发出请求。
        await checkpoint_if_cancelled()
        return result

    return run


class SQLiteSession(AsyncSession):
    """只保护一次数据库调用。事务之间的等待、计算和模型请求仍然可以停止。"""

    execute = _statement(AsyncSession.execute)
    scalar = _statement(AsyncSession.scalar)
    scalars = _statement(AsyncSession.scalars)
    get = _statement(AsyncSession.get)
    flush = _statement(AsyncSession.flush)

    async def commit(self) -> None:
        await checkpoint_if_cancelled()
        # 已提交就应当返回成功，不能事后将落盘的记录报告为失败。
        with CancelScope(shield=True):
            await super().commit()

    async def rollback(self) -> None:
        with CancelScope(shield=True):
            await super().rollback()
