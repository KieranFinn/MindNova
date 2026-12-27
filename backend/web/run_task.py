"""浏览器离开时中断尚未完成的模型请求，已提交的结果仍可用原编号查回。"""

from typing import Awaitable, TypeVar

import anyio
from fastapi import HTTPException, Request

from domain.ports import LLMError
from services.errors import AnalysisValidationError
from web.errors import http_error

T = TypeVar("T")


async def run_task(request: Request, work: Awaitable[T], *, model_errors: bool = False) -> T:
    """人不等了就停下，马上断开和模型的连接。已经在存的会存完。"""
    result: list[T] = []
    failure: Exception | None = None
    async with anyio.create_task_group() as group:
        async def watch() -> None:
            while not await request.is_disconnected():
                await anyio.sleep(0.1)
            group.cancel_scope.cancel()

        group.start_soon(watch)
        try:
            result.append(await work)
        except Exception as error:
            failure = error
        group.cancel_scope.cancel()
    if result:
        return result[0]
    if model_errors and isinstance(failure, AnalysisValidationError):
        raise HTTPException(502, {"code": "invalid_answer", "message": str(failure)})
    if isinstance(failure, (ValueError, LLMError)):
        raise http_error(failure) from failure
    raise failure or HTTPException(409, "已取消")
