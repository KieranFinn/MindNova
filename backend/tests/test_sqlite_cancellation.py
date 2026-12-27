"""在真正的 SQL 语句边界发出停止，核对后续动作、事务内容和连接复用。"""

import asyncio

import pytest
import pytest_asyncio
from anyio import CancelScope, lowlevel
from sqlalchemy import event, select, text
from sqlalchemy.ext.asyncio import create_async_engine

from domain.datetime_utils import utc_now
from infra.db import AsyncSessionLocal, DBGeneration


@pytest_asyncio.fixture
async def storage(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'cancel.db'}", pool_size=1, max_overflow=0)
    try:
        async with engine.begin() as db:
            await db.run_sync(DBGeneration.__table__.create)
        yield engine
    finally:
        await engine.dispose()


def record():
    return DBGeneration(node_id="node", request_id="ask", created_at=utc_now())


@pytest.mark.parametrize("method", ["execute", "scalar", "scalars", "get", "flush"])
async def test_stop_during_a_statement_reuses_the_connection_and_does_not_continue(storage, method):
    invalidated = []
    event.listen(storage.sync_engine, "invalidate", lambda *_: invalidated.append(True))
    before = asyncio.all_tasks()
    async with AsyncSessionLocal(bind=storage) as db:
        await db.execute(text("SELECT 1"))
        with CancelScope() as stop:
            event.listen(storage.sync_engine, "before_cursor_execute", lambda *_: stop.cancel(), once=True)
            if method == "get":
                await db.get(DBGeneration, "node")
            elif method == "flush":
                db.add(record())
                await db.flush()
            else:
                await getattr(db, method)(select(DBGeneration))
            pytest.fail("中途停止后不能再运行下一步")
        assert stop.cancelled_caught
        await db.rollback()
        assert await db.scalar(select(DBGeneration)) is None
    assert not invalidated
    assert storage.pool.checkedout() == 0
    assert not [t for t in asyncio.all_tasks() - before if not t.done()]


async def test_already_cancelled_does_not_start_another_query_or_commit(storage):
    statements = []
    event.listen(storage.sync_engine, "before_cursor_execute", lambda *args: statements.append(args[2]))
    async with AsyncSessionLocal(bind=storage) as db:
        db.add(record())
        for work in (lambda: db.scalar(select(DBGeneration)), db.flush, db.commit):
            with CancelScope() as stop:
                stop.cancel()
                await work()
                pytest.fail("停止后不应开始")
            assert stop.cancelled_caught
        assert not statements
        await db.rollback()
        assert await db.scalar(select(DBGeneration)) is None


async def test_commit_that_has_already_started_reports_its_real_result(storage):
    async with AsyncSessionLocal(bind=storage) as db:
        db.add(record())
        await db.flush()
        committed = False
        with CancelScope() as stop:
            event.listen(storage.sync_engine, "commit", lambda *_: stop.cancel(), once=True)
            await db.commit()
            committed = True
            await lowlevel.checkpoint()
        assert stop.cancelled_caught and committed
    async with AsyncSessionLocal(bind=storage) as db:
        assert (await db.get(DBGeneration, "node")).request_id == "ask"


async def test_cancelled_operation_can_still_finish_rollback(storage):
    async with AsyncSessionLocal(bind=storage) as db:
        db.add(record())
        await db.flush()
        rolled_back = False
        with CancelScope() as stop:
            stop.cancel()
            await db.rollback()
            rolled_back = True
            await lowlevel.checkpoint()
        assert stop.cancelled_caught and rolled_back
        assert await db.scalar(select(DBGeneration)) is None
        db.add(record())
        await db.commit()
    assert storage.pool.checkedout() == 0
