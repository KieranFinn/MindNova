"""付费请求的登记处：同一个编号只做一次，能停，断线或重启之后能查。"""

import uuid
from contextlib import contextmanager
from typing import Any, Awaitable, Callable, Iterator, TypeVar

import anyio
from anyio import CancelScope, get_cancelled_exc_class

from domain.datetime_utils import utc_now
from domain.operation import Action, Operation, State, fingerprint_of
from domain.ports import LLMError, OperationRepository, RepositoryIntegrityError, UnitOfWork
from services.errors import AnalysisValidationError, ConflictError, ContextBudgetExceeded, NotFoundError

T = TypeVar("T")
# 把“做成了”和结果写进同一次提交。参数是结果的编号
Settle = Callable[[str | None], Awaitable[None]]

_REFUSED: dict[State, tuple[str, str]] = {
    "running": ("这一次还在做，请稍等", "operation_running"),
    "unknown": ("上次做到一半程序就退出了，不知道模型有没有收费。要再来一次，请重新点", "outcome_unknown"),
}
_STOPPED = ("已停止", "operation_cancelled")


async def unregistered(_: str | None) -> None:
    """不登记的调用（测试、不花钱的操作）用它占位。"""


class LiveOperations:
    """正在做的那些。整个引擎共用一份，别的请求才停得了它。"""

    def __init__(self) -> None:
        self.running: dict[str, tuple[CancelScope, anyio.Event]] = {}

    @contextmanager
    def track(self, request_id: str) -> Iterator[CancelScope]:
        done = anyio.Event()
        with CancelScope() as scope:
            self.running[request_id] = (scope, done)
            try:
                yield scope
            finally:
                del self.running[request_id]
                done.set()

    async def stop(self, request_id: str) -> None:
        """停下，并等它收拾干净。已经在保存的会存完。"""
        if found := self.running.get(request_id):
            scope, done = found
            scope.cancel()
            await done.wait()


class Operations:
    def __init__(self, repo: OperationRepository, unit_of_work: UnitOfWork, live: LiveOperations):
        self.repo = repo
        self.unit_of_work = unit_of_work
        self.live = live

    async def run(
        self,
        request_id: str | None,
        region_id: str,
        action: Action,
        inputs: dict[str, Any],
        work: Callable[[Settle], Awaitable[T]],
        recall: Callable[[str | None], Awaitable[T]],
    ) -> T:
        """work 去做，recall 按结果编号把已经做成的取回来。界面没给编号，就在这里起一个。"""
        mine = Operation(request_id or str(uuid.uuid4()), region_id, action, fingerprint_of(inputs), "running", utc_now())
        known = await self.repo.get(mine.request_id) if request_id else None
        if known and (known.action, known.region_id, known.fingerprint) != (mine.action, mine.region_id, mine.fingerprint):
            raise ConflictError("同一个请求编号对应了不同的内容", "request_reused")
        if known and known.state == "committed":
            return await recall(known.result_id)
        if known and known.state in _REFUSED:
            raise ConflictError(*_REFUSED[known.state])
        try:
            await self.repo.start(mine)
            await self.unit_of_work.commit()
        except RepositoryIntegrityError as error:  # 别处同一刻也发了这一个
            await self.unit_of_work.rollback()
            raise ConflictError(*_REFUSED["running"]) from error
        return await self._work(mine.request_id, work)

    async def _work(self, request_id: str, work: Callable[[Settle], Awaitable[T]]) -> T:
        settled = False

        async def settle(result_id: str | None) -> None:
            nonlocal settled
            settled = True
            await self.repo.finish(request_id, "committed", result_id=result_id)

        with self.live.track(request_id):
            try:
                result = await work(settle)
                if not settled:
                    await settle(None)
                await self.unit_of_work.commit()
                return result
            except BaseException as error:
                with CancelScope(shield=True):
                    await self.unit_of_work.rollback()
                    state, code = _ending(error)
                    await self.repo.finish(request_id, state, error_code=code)  # 已经登记成做成的，不会被改掉
                    await self.unit_of_work.commit()
                raise
        raise ConflictError(*_STOPPED)

    async def get(self, request_id: str) -> Operation:
        found = await self.repo.get(request_id)
        if found is None:
            raise NotFoundError("没有这一次请求的记录")
        return found

    async def cancel(self, request_id: str) -> Operation:
        """只拦得住还没做完的。已经存好的结果照样留着，返回它现在真正的状态。"""
        await self.get(request_id)
        await self.live.stop(request_id)
        await self.unit_of_work.rollback()  # 换一个新的读，看得到它刚写下的结局
        return await self.get(request_id)


def _ending(error: BaseException) -> tuple[State, str]:
    if isinstance(error, get_cancelled_exc_class()):
        return "cancelled", "cancelled"
    if isinstance(error, LLMError):
        return "failed", error.code
    if isinstance(error, ConflictError):
        return "failed", error.code or "conflict"
    kinds = ((AnalysisValidationError, "invalid_answer"), (ContextBudgetExceeded, "context_budget_exceeded"), (NotFoundError, "not_found"), (ValueError, "refused"))
    return "failed", next((code for kind, code in kinds if isinstance(error, kind)), "internal")
