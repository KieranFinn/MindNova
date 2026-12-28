"""同号请求的写入条件必须在拿到写锁后仍然成立。"""
from dataclasses import replace
from datetime import timedelta
from unittest.mock import AsyncMock

import pytest

from domain.datetime_utils import utc_now
from domain.operation import CANCELLED_FINAL, Operation, fingerprint_of
from domain.ports import RepositoryIntegrityError
from infra.repositories import OperationRepository
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.errors import ConflictError
from services.operations import LiveOperations, Operations


async def test_failed_claim_allows_only_the_same_request_and_keeps_the_original_date(db):
    repo = OperationRepository(db)
    claim = Operation("once", "area", "knowledge", fingerprint_of({"n": 1}), "running", utc_now())
    await repo.start(claim)
    await repo.finish(claim.request_id, "failed", error_code="timeout")
    await db.commit()
    failed = await repo.get(claim.request_id)
    for other in (replace(claim, action="report"), replace(claim, region_id="other"),
                  replace(claim, fingerprint=fingerprint_of({"n": 2}))):
        with pytest.raises(RepositoryIntegrityError):
            await repo.start(other)
        await db.rollback()
        assert await repo.get(claim.request_id) == failed

    await repo.start(replace(claim, created_at=claim.created_at + timedelta(days=1)))
    assert await repo.get(claim.request_id) == replace(failed, state="running", error_code=None)
    await repo.finish(claim.request_id, "cancelled", error_code=CANCELLED_FINAL)
    await db.commit()
    with pytest.raises(RepositoryIntegrityError):
        await repo.start(claim)
    await db.rollback()
    assert (await repo.get(claim.request_id)).error_code == CANCELLED_FINAL


@pytest.mark.parametrize("region, denied", [("area", False), ("other", True)])
async def test_local_collision_rechecks_identity_before_recalling_a_saved_result(db, monkeypatch, region, denied):
    repo = OperationRepository(db)
    start = repo.start

    async def after_other_window(claim):
        # 本次读到空记录，拿到写锁时另一个窗口已提交。
        await start(replace(claim, region_id="area"))
        await repo.finish("once", "committed", result_id="original")
        await db.commit()
        await start(claim)

    monkeypatch.setattr(repo, "start", after_other_window)
    ledger = Operations(repo, SQLAlchemyUnitOfWork(db), LiveOperations())
    work, recall = AsyncMock(), AsyncMock(return_value="recovered")
    pending = ledger.local("once", region, "relation_save", {}, work, recall)
    if denied:
        with pytest.raises(ConflictError) as exc:
            await pending
        assert exc.value.code == "request_reused"
        recall.assert_not_awaited()
    else:
        assert await pending == "recovered"
        recall.assert_awaited_once_with("original")
    work.assert_not_awaited()
