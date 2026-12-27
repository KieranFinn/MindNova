"""即使「停止」比付费请求先到，晚到的请求也不能越过登记调用模型。"""

import asyncio

import pytest
from sqlalchemy import text

from app.deps import live_operations
from app.main import app
from infra.db import get_db
from infra.repositories.operations import OperationRepository
from infra.unit_of_work import SQLAlchemyUnitOfWork
from tests.http_helpers import ask, new_region
from tests.merge_helpers import call, new_id, watch
from tests.test_operations import hold, restart, rows


async def follow_up(client):
    node = (await new_region(client, "迟到的追问"))["rootNodeId"]
    message = await ask(client, node, "以下文字不应写进取消记录")
    return f"/nodes/{node}/follow-ups", {"messageId": message["id"], "requestId": new_id()}


async def stop(client, number):
    return await call(client, "POST", f"/operations/{number}/cancel", preventStart=True)


async def test_reservation_is_explicit_and_validated_and_survives_restart(client):
    path, body = await follow_up(client)
    number = body["requestId"]
    url = f"/operations/{number}"
    await call(client, "GET", url, 404)
    await call(client, "POST", url + "/cancel", 404)
    await call(client, "POST", url + "/cancel", 404, preventStart=False)
    await call(client, "POST", "/operations/unknown/cancel", 404)
    await call(client, "POST", "/operations/unknown/cancel", 422, preventStart=True)
    await call(client, "POST", url + "/cancel", 422, preventStart="true")
    assert await rows() == []

    llm = watch()
    first, second = await asyncio.gather(stop(client, number), stop(client, number))
    assert first == second == await call(client, "GET", url)
    assert (first["state"], first["errorCode"], first["resultId"]) == ("cancelled", "cancelled_before_start", None)
    assert first["action"] == "prevent_start" and first["regionId"] == ""
    assert number not in live_operations.preventing
    await restart()
    denied = await call(client, "POST", path, 409, **body)
    assert denied["detail"]["code"] == "operation_cancelled" and llm.seen == []
    assert first == await stop(client, number)
    record, = await rows()
    assert not record["fingerprint"] and body["messageId"] not in str(record)
    async for db in app.dependency_overrides[get_db]():
        await db.execute(text("UPDATE operation_requests SET created_at = datetime('now', '-31 days')"))
        await db.commit()
    await restart()
    await call(client, "GET", url, 404)


@pytest.mark.parametrize("window", ["before_insert", "before_commit", "after_commit"])
async def test_stop_covers_each_registration_window(client, monkeypatch, window):
    """精确停在读完旧记录、已拿写锁或登记刚可见处。模型入口一次都不能进。"""
    path, body = await follow_up(client)
    number = body["requestId"]
    llm = watch()
    waiting, release, stopping = asyncio.Event(), asyncio.Event(), asyncio.Event()
    start = OperationRepository.start
    commit = SQLAlchemyUnitOfWork.commit
    stop_live = live_operations.stop

    async def pause():
        waiting.set()
        await asyncio.wait_for(release.wait(), 5)

    async def delayed_start(repo, request):
        if window == "before_insert":
            await pause()
        await start(repo, request)
        if window == "before_commit":
            await pause()
        if window == "after_commit":
            repo.db.info["hold"] = True

    async def delayed_commit(work):
        await commit(work)
        if work.session.info.pop("hold", False):
            await pause()

    async def stopping_now(key):
        stopping.set()
        await stop_live(key)

    monkeypatch.setattr(OperationRepository, "start", delayed_start)
    monkeypatch.setattr(SQLAlchemyUnitOfWork, "commit", delayed_commit)
    monkeypatch.setattr(live_operations, "stop", stopping_now)
    working = asyncio.create_task(client.post("/api/v1" + path, json=body))
    try:
        await asyncio.wait_for(waiting.wait(), 3)
        cancelling = asyncio.create_task(stop(client, number))
        await asyncio.wait_for(stopping.wait(), 3)
        if window == "before_insert":
            assert (await asyncio.wait_for(cancelling, 3))["state"] == "cancelled"
        else:
            assert not cancelling.done()
    finally:
        release.set()
    response, record = await asyncio.wait_for(asyncio.gather(working, cancelling), 5)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "operation_cancelled"
    code = "cancelled_before_start" if window == "before_insert" else "cancelled_final"
    assert (record["state"], record["errorCode"], record["resultId"]) == ("cancelled", code, None)
    assert record == await call(client, "GET", f"/operations/{number}")
    assert number not in live_operations.running and number not in live_operations.preventing
    await restart()
    assert (await call(client, "POST", path, 409, **body))["detail"]["code"] == "operation_cancelled"
    assert llm.seen == []
    # 人主动重试用新号，能生成；旧请求再迟到也不能触发第二次生成。
    retried = {**body, "requestId": new_id()}
    suggestions = await call(client, "POST", path, **retried)
    assert suggestions["questions"]
    assert (await call(client, "POST", path, 409, **body))["detail"]["code"] == "operation_cancelled"
    assert len(llm.seen) == 1


async def test_explicit_stop_stops_running_and_only_a_new_number_can_retry(client):
    path, body = await follow_up(client)
    number = body["requestId"]
    llm = hold()
    running = asyncio.create_task(client.post("/api/v1" + path, json=body))
    try:
        await asyncio.wait_for(llm.asked.wait(), 3)
        stopped = await asyncio.wait_for(stop(client, number), 3)
        assert stopped["state"] == "cancelled" and stopped["errorCode"] == "cancelled_final"
        assert llm.closed and llm.calls == 1
    finally:
        llm.go.set()
        response = await asyncio.wait_for(running, 3)
    assert response.status_code == 409
    assert await stop(client, number) == stopped
    assert (await call(client, "POST", path, 409, **body))["detail"]["code"] == "operation_cancelled"
    assert llm.calls == 1


async def test_explicit_stop_during_ordinary_cancel_also_prevents_late_retry(client, monkeypatch):
    # 旧版普通取消已经选好可重试的结局，尚未落库。新版取消必须等它收尾再锁号。
    path, body = await follow_up(client)
    number = body["requestId"]
    llm = hold()
    waiting, release, preventing = asyncio.Event(), asyncio.Event(), asyncio.Event()
    finish = OperationRepository.finish
    stop_live = live_operations.stop

    async def finish_late(repo, key, state, **fields):
        if state == "cancelled" and fields.get("error_code") == "cancelled":
            waiting.set()
            await asyncio.wait_for(release.wait(), 5)
        await finish(repo, key, state, **fields)

    async def signal_stop(key):
        if key in live_operations.preventing:
            preventing.set()
        await stop_live(key)

    monkeypatch.setattr(OperationRepository, "finish", finish_late)
    monkeypatch.setattr(live_operations, "stop", signal_stop)
    working = asyncio.create_task(client.post("/api/v1" + path, json=body))
    try:
        await asyncio.wait_for(llm.asked.wait(), 3)
        ordinary = asyncio.create_task(call(client, "POST", f"/operations/{number}/cancel"))
        await asyncio.wait_for(waiting.wait(), 3)
        explicit = asyncio.create_task(stop(client, number))
        await asyncio.wait_for(preventing.wait(), 3)
    finally:
        release.set()
        llm.go.set()
    original, old, latest = await asyncio.wait_for(asyncio.gather(working, ordinary, explicit), 5)
    assert original.status_code == 409 and old["state"] == "cancelled"
    assert latest["state"] == "cancelled" and latest["errorCode"] == "cancelled_final"
    assert (await call(client, "POST", path, 409, **body))["detail"]["code"] == "operation_cancelled"
    assert llm.calls == 1 and llm.closed


async def test_committed_wins_and_orphaned_running_or_unknown_never_claims_stopped(client):
    path, body = await follow_up(client)
    number = body["requestId"]
    llm = watch()
    suggestions = await call(client, "POST", path, **body)
    before = await call(client, "GET", f"/operations/{number}")
    assert before["state"] == "committed" and before["resultId"]
    assert before == await stop(client, number)
    assert suggestions == await call(client, "GET", path + f"?messageId={body['messageId']}&requestId={number}")

    # 模拟没有本进程停止开关的任务，无法确认就保持原状态。
    async for db in app.dependency_overrides[get_db]():
        await db.execute(text("UPDATE operation_requests SET state = 'running', result_id = NULL"))
        await db.commit()
    assert (await stop(client, number))["state"] == "running"
    await restart()
    assert (await stop(client, number))["state"] == "unknown"
    assert (await call(client, "POST", path, 409, **body))["detail"]["code"] == "outcome_unknown"
    assert len(llm.seen) == 1
