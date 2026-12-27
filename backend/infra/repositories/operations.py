"""付费请求的登记。"""

from sqlalchemy import select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError

from domain.operation import CANCELLED_FINAL, Operation, State
from domain.ports import RepositoryIntegrityError
from infra.db import DBOperation
from infra.repositories.base import SQLiteRepository


class OperationRepository(SQLiteRepository):
    async def get(self, request_id: str) -> Operation | None:
        rows = await self.db.execute(select(DBOperation).where(DBOperation.request_id == request_id).execution_options(populate_existing=True))
        row = rows.scalar_one_or_none()
        return Operation(
            row.request_id, row.region_id, row.action, row.fingerprint, row.state, row.created_at, row.result_id, row.error_code,
        ) if row else None

    async def prevent_start(self, marker: Operation) -> None:
        # 与 start 竞争同一个主键。不能用 REPLACE，否则会丢掉已经提交的结果。
        await self.db.execute(insert(DBOperation).values(**vars(marker)).on_conflict_do_update(
            index_elements=[DBOperation.request_id], set_={"error_code": CANCELLED_FINAL},
            where=(DBOperation.state == "cancelled") & (DBOperation.action != "prevent_start"),
        ))

    async def start(self, operation: Operation) -> None:
        # 上次明确没做成的可以重来，正在做的、做成的、说不清的都不行
        again = await self.db.execute(
            update(DBOperation).where(
                DBOperation.request_id == operation.request_id, DBOperation.state.in_(("failed", "cancelled")),
                DBOperation.region_id == operation.region_id, DBOperation.action == operation.action,
                DBOperation.fingerprint == operation.fingerprint, DBOperation.error_code.is_distinct_from(CANCELLED_FINAL),
            )
            .values(state="running", result_id=None, error_code=None)
        )
        if again.rowcount:
            return
        try:
            await self.db.execute(insert(DBOperation), [operation.__dict__])
        except IntegrityError as error:
            raise RepositoryIntegrityError(str(error)) from error

    async def finish(self, request_id: str, state: State, *, result_id: str | None = None, error_code: str | None = None) -> None:
        await self.db.execute(
            update(DBOperation).where(DBOperation.request_id == request_id, DBOperation.state == "running")
            .values(state=state, result_id=result_id, error_code=error_code)
        )
