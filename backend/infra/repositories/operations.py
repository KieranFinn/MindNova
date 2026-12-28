"""付费请求的登记。"""

from sqlalchemy import and_, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError

from domain.operation import CANCELLED_FINAL, Operation, State
from domain.ports import RepositoryIntegrityError
from infra.db import DBOperation
from infra.repositories.base import SQLiteRepository


class OperationRepository(SQLiteRepository):
    async def get(self, request_id: str) -> Operation | None:
        row = await self.db.get(DBOperation, request_id, populate_existing=True)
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
        # 同一请求明确失败或普通取消后才可重试。保留最初登记时间，不覆盖已封存的编号。
        claim = insert(DBOperation).values(**vars(operation))
        retry = and_(
            DBOperation.state.in_(("failed", "cancelled")), DBOperation.error_code.is_distinct_from(CANCELLED_FINAL),
            DBOperation.region_id == claim.excluded.region_id, DBOperation.action == claim.excluded.action,
            DBOperation.fingerprint == claim.excluded.fingerprint,
        )
        try:
            saved = await self.db.execute(claim.on_conflict_do_update(
                index_elements=[DBOperation.request_id], where=retry,
                set_={"state": "running", "result_id": None, "error_code": None},
            ))
        except IntegrityError as error:
            raise RepositoryIntegrityError(str(error)) from error
        if saved.rowcount != 1:
            raise RepositoryIntegrityError("请求编号已登记")

    async def finish(self, request_id: str, state: State, *, result_id: str | None = None, error_code: str | None = None) -> None:
        await self.db.execute(
            update(DBOperation).where(DBOperation.request_id == request_id, DBOperation.state == "running")
            .values(state=state, result_id=result_id, error_code=error_code)
        )
