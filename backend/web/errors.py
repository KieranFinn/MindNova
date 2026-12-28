from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError

from domain.ports import LLMError
from services.errors import (
    AnalysisValidationError,
    ConflictError,
    ContextBudgetExceeded,
    NotFoundError,
)


def http_error(error: Exception, legacy: bool = False) -> HTTPException:
    """领域错误 → HTTP 状态码。legacy 保留旧接口一律 400 的约定。"""
    if isinstance(error, LLMError):
        return HTTPException(502, {"code": error.code, "message": str(error)})
    if legacy:
        return HTTPException(400, str(error))
    if isinstance(error, NotFoundError):
        return HTTPException(404, str(error))
    if isinstance(error, ConflictError):
        return HTTPException(409, {"code": error.code, "message": str(error)} if error.code else str(error))
    return HTTPException(422, str(error))


@contextmanager
def api_errors(*, legacy: bool = False, model_errors: bool = False) -> Iterator[None]:
    """只转换当前业务操作的可读错误，保持依赖、请求校验及响应编码各自的异常边界。"""
    caught = (ValueError, LLMError) if model_errors else ValueError
    try:
        yield
    except caught as error:
        raise http_error(error, legacy=legacy) from error


def stream_error(error: Exception, fallback: str) -> dict[str, str]:
    """流里的错误：code 给界面判断该引导去哪，message 给人看。"""
    if isinstance(error, LLMError):
        code = error.code
    elif isinstance(error, ContextBudgetExceeded):
        code = "context_budget_exceeded"
    elif isinstance(error, ConflictError):
        code = error.code or "conflict"
    elif isinstance(error, AnalysisValidationError):
        code = "invalid_report"
    elif isinstance(error, SQLAlchemyError):
        # 数据库报错里可能带着整条 SQL 和参数，不直接给出去
        return {"code": "persistence_failed", "message": "保存失败，请重试"}
    else:
        code = fallback
    return {"code": code, "message": str(error)}
