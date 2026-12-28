"""会花钱的请求先登记再发：同一个编号只做一次，断了线、重启过，都说得清做到了哪一步。"""

import asyncio

import pytest
from sqlalchemy import text

import app.deps as deps
from app.deps import get_llm_client
from app.main import app
from infra.db import get_db, init_db
from tests.bigbang_helpers import ReportModel, report_body, watch_report
from tests.http_helpers import ask, new_region
from tests.merge_helpers import call, merge, new_id, pick, preview, two, watch


async def rows() -> list[dict]:
    async for session in app.dependency_overrides[get_db]():
        return [dict(row._mapping) for row in await session.execute(text("SELECT * FROM operation_requests ORDER BY created_at, request_id"))]
    raise AssertionError


async def restart() -> None:
    """引擎重新打开：同一个库再走一遍启动。"""
    async for session in app.dependency_overrides[get_db]():
        await init_db(session.bind)


class Held(ReportModel):
    """说第一个字之前停住，等人放行。"""

    def __init__(self):
        super().__init__()
        self.asked, self.go, self.calls, self.closed = asyncio.Event(), asyncio.Event(), 0, False

    async def chat_stream(self, messages, json_output=False):
        self.calls += 1
        self.asked.set()
        try:
            await self.go.wait()
        except asyncio.CancelledError:
            self.closed = True
            raise
        async for chunk in super().chat_stream(messages, json_output):
            yield chunk


def hold() -> Held:
    llm = Held()
    app.dependency_overrides[get_llm_client] = lambda: llm
    return llm


async def paid_requests(client) -> dict[str, tuple[str, dict, str]]:
    """每一种会花钱的请求：地址、内容、登记的名字。"""
    region, a, b = await two(client)
    root = next(node for node in await call(client, "GET", f"/regions/{region}/nodes") if node["parentId"] is None and node["id"] != b)
    said = (await call(client, "GET", f"/nodes/{a}/messages"))[1]["id"]
    return {
        "abstract": (f"/regions/{region}/abstract", {}, region),
        "follow_ups": (f"/nodes/{a}/follow-ups", {"messageId": said}, region),
        "knowledge": (f"/nodes/{root['id']}/knowledge", {"messageId": (await call(client, "GET", f"/nodes/{root['id']}/messages"))[1]["id"]}, region),
        "merge_points": (f"/regions/{region}/merges/preview", {"sourceIds": [a, b], "mode": "model"}, region),
    }


async def test_every_paid_request_is_done_once_per_number(client):
    for action, (path, body, region) in (await paid_requests(client)).items():
        llm, number = watch(), new_id()
        first = await call(client, "POST", path, **body, requestId=number)
        again = await call(client, "POST", path, **body, requestId=number)
        assert again == first and len(llm.seen) == 1, action
        found = await call(client, "GET", f"/operations/{number}")
        assert (found["action"], found["state"], found["regionId"], found["errorCode"]) == (action, "committed", region, None)
        # 不带编号也登记，后台自己起一个
        await call(client, "POST", path, **body)
        assert [row["state"] for row in await rows() if row["action"] == action] == ["committed", "committed"]


async def test_the_report_and_the_merge_are_registered_too(client):
    region, a, b = await two(client)
    nodes = await call(client, "GET", f"/regions/{region}/nodes")
    root = next(n["parentId"] for n in nodes if n["id"] == a)
    consent = await report_body(client, region, root)
    llm, number = watch_report(), consent["requestId"]
    path = f"/api/v1/regions/{region}/analysis/bigbang"
    assert (await client.post(path, json={"requestId": new_id(), "modelVersion": 0})).status_code == 422
    assert not llm.seen
    bodies = [(await client.post(path, json=consent)).text for _ in range(2)]
    assert bodies[0] == bodies[1]
    assert len(llm.seen) == 1 and all("event: report" in body for body in bodies)
    report = await call(client, "GET", f"/regions/{region}/analysis/bigbang")
    assert (await call(client, "GET", f"/operations/{number}"))["resultId"] == report["id"]
    made = await merge(client, region, a, b)
    done = await call(client, "GET", f"/operations/{made['id']}")
    assert (done["action"], done["state"], done["resultId"]) == ("merge", "committed", made["id"])


async def test_recover_only_the_report_committed_by_this_request_even_after_restart(client):
    region, a, b = await two(client)
    other = await new_region(client, "另一个窗口")
    path = f"/regions/{region}/analysis/bigbang"
    not_report = new_id()
    await preview(client, region, a, b, requestId=not_report, mode="model")
    llm = watch_report()
    before_first = await report_body(client, region, a, b)
    first = before_first["requestId"]
    response = await client.post(f"/api/v1{path}", json=before_first)
    assert "event: report" in response.text
    stale = await client.post(f"/api/v1{path}", json={**before_first, "requestId": new_id()})
    assert "report_scope_changed" in stale.text and len(llm.seen) == 1
    after = await report_body(client, region, a, b, second=True)
    second = after["requestId"]
    assert after["opportunity"] != before_first["opportunity"]
    assert "event: report" in (await client.post(f"/api/v1{path}", json=after)).text
    assert len(llm.seen) == 2
    await restart()
    before = await rows()
    newest = await call(client, "GET", path)
    recovered = await call(client, "GET", f"{path}?requestId={first}")
    assert recovered["id"] == (await call(client, "GET", f"/operations/{first}"))["resultId"]
    assert recovered["id"] != newest["id"]
    assert newest == await call(client, "GET", f"{path}?requestId={second}")
    for wrong in (not_report, new_id()):
        await call(client, "GET", f"{path}?requestId={wrong}", 404)
    await call(client, "GET", f"/regions/{other['id']}/analysis/bigbang?requestId={first}", 404)
    await call(client, "GET", f"{path}?requestId=", 422)
    assert len(llm.seen) == 2 and before == await rows()


async def pending_report(client, region, a, b):
    watch_report()
    first = await report_body(client, region, a, b)
    result = await client.post(f"/api/v1/regions/{region}/analysis/bigbang", json=first)
    assert "event: report" in result.text
    return await report_body(client, region, a, b, second=True)


async def test_unfinished_report_recovery_does_not_return_an_older_report_or_restart_generation(client):
    region, a, b = await two(client)
    path = f"/regions/{region}/analysis/bigbang"
    consent = await pending_report(client, region, a, b)
    llm, number = hold(), consent["requestId"]
    loading = asyncio.create_task(client.post(f"/api/v1{path}", json=consent))
    try:
        await asyncio.wait_for(llm.asked.wait(), 3)
        await call(client, "GET", f"{path}?requestId={number}", 404)
        stopped = await call(client, "POST", f"/operations/{number}/cancel")
        assert stopped["state"] == "cancelled"
        await call(client, "GET", f"{path}?requestId={number}", 404)
        assert llm.calls == 1
    finally:
        llm.go.set()
        await loading


@pytest.mark.parametrize("change", ["delete-region", "delete-branch", "change-message", "add-root", "chat", "placement"])
async def test_late_report_cannot_restore_removed_sources_and_counts_concurrent_changes(client, change):
    region, a, b = await two(client)
    path = f"/regions/{region}/analysis/bigbang"
    consent = await pending_report(client, region, a, b)
    earlier = await call(client, "GET", path)
    llm, number = hold(), consent["requestId"]
    loading = asyncio.create_task(client.post(f"/api/v1{path}", json=consent))
    try:
        await asyncio.wait_for(llm.asked.wait(), 3)
        if change == "delete-region":
            await call(client, "DELETE", f"/regions/{region}")
        elif change == "delete-branch":
            await call(client, "DELETE", f"/nodes/{a}")
        elif change == "change-message":
            # 模拟外部恢复旧版本，保留同一条消息的编号。
            async for session in app.dependency_overrides[get_db]():
                await session.execute(text("UPDATE messages SET content='替代原话' WHERE node_id=:node"), {"node": b})
                await session.commit()
        elif change == "add-root":
            await call(client, "POST", f"/regions/{region}/roots", title="新增起点")
        elif change == "chat":
            watch()  # 让新对话直接完成，旧报告仍在另一个窗口等待模型。
            await ask(client, b, "生成报告的同时继续聊")
        else:
            await call(client, "PUT", f"/nodes/{a}/placement", placement="independent")
    finally:
        llm.go.set()
        response = await asyncio.wait_for(loading, 5)
    assert llm.calls == 1
    # 将来源移到其他位置也会改变预览所依据的路径。
    if change in {"delete-region", "delete-branch", "change-message", "placement"}:
        async for session in app.dependency_overrides[get_db]():
            saved = await session.scalars(text("SELECT id FROM reports WHERE region_id=:id"), {"id": region})
            ids = list(saved)
        assert ids == ([] if change == "delete-region" else [earlier["id"]])
        assert "event: report" not in response.text and "report_sources_changed" in response.text
        await call(client, "GET", f"{path}?requestId={number}", 404)
        if change == "delete-region":
            await call(client, "GET", f"/operations/{number}", 404)
        else:
            operation = await call(client, "GET", f"/operations/{number}")
            assert operation["state"] == "failed" and operation["errorCode"] == "report_sources_changed"
            assert operation["resultId"] is None
        return
    assert "event: report" in response.text
    recovered = await call(client, "GET", f"{path}?requestId={number}")
    assert recovered["id"] != earlier["id"]
    assert recovered["stale"] is (change == "add-root")
    assert recovered["newRounds"] == (1 if change == "chat" else 0)
    # 第二次预览前补充两轮新问答，后续并发操作不能被倒灌进当时的快照。
    old = earlier["content"]["stats"]
    assert recovered["content"]["stats"] == {
        **old, "rounds": old["rounds"] + 2,
        "coverage": {**old["coverage"], "total": old["coverage"]["total"] + 4},
    }


async def test_a_number_cannot_be_used_for_something_else(client):
    requests = await paid_requests(client)
    path, body, _ = requests["follow_ups"]
    number = new_id()
    await call(client, "POST", path, **body, requestId=number)
    llm = watch()
    other_path, other_body, _ = requests["knowledge"]
    refused = await client.post(f"/api/v1{other_path}", json={**other_body, "requestId": number})
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "request_reused" and llm.seen == []
    assert (await client.post(f"/api/v1{path}", json={**body, "requestId": "随便写的"})).status_code == 422


async def test_follow_up_recovery_is_bound_to_the_original_question_and_committed_request(client):
    region, a, b = await two(client)
    source = (await call(client, "GET", f"/nodes/{a}/messages"))[1]["id"]
    other = (await new_region(client, "另区"))["rootNodeId"]
    path = f"/nodes/{a}/follow-ups"
    llm, number, wrong = watch(), new_id(), new_id()
    suggestions = await call(client, "POST", path, messageId=source, requestId=number)
    await call(client, "POST", f"/nodes/{a}/knowledge", messageId=source, requestId=wrong)
    before = await rows()
    query = f"?requestId={number}&messageId={source}"
    assert await call(client, "GET", path + query) == suggestions
    for bad in (query.replace(number, new_id()), query.replace(number, wrong), query.replace(source, new_id())):
        await call(client, "GET", path + bad, 404)
    for node in (b, other):
        await call(client, "GET", f"/nodes/{node}/follow-ups{query}", 404)
    assert len(llm.seen) == 2 and before == await rows()
    await call(client, "DELETE", f"/regions/{region}")
    await call(client, "GET", path + query, 404)
    assert len(llm.seen) == 2


@pytest.mark.parametrize("action", ["follow_ups", "knowledge"])
async def test_stop_analysis_cancels_in_flight_model_and_keeps_no_result(client, action):
    path, body, _ = (await paid_requests(client))[action]
    llm, number = hold(), new_id()
    loading = asyncio.create_task(client.post(f"/api/v1{path}", json={**body, "requestId": number}))
    try:
        await asyncio.wait_for(llm.asked.wait(), 3)
        outcome = await call(client, "POST", f"/operations/{number}/cancel")
        assert outcome["state"] == "cancelled" and outcome["resultId"] is None
    finally:
        llm.go.set()
        result = await asyncio.wait_for(loading, 5)
    assert result.status_code == 409 and result.json()["detail"]["code"] == "operation_cancelled"
    if action == "follow_ups":
        await call(client, "GET", f"{path}?requestId={number}&messageId={body['messageId']}", 404)
    else:
        assert await call(client, "GET", path) == []
    assert llm.calls == 1 and llm.closed


async def test_asking_again_while_it_is_running_never_starts_a_second_one(client):
    path, body, _ = (await paid_requests(client))["follow_ups"]
    llm, number = hold(), new_id()
    first = asyncio.create_task(client.post(f"/api/v1{path}", json={**body, "requestId": number}))
    await llm.asked.wait()
    assert (await call(client, "GET", f"/operations/{number}"))["state"] == "running"
    refused = await client.post(f"/api/v1{path}", json={**body, "requestId": number})
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "operation_running"
    llm.go.set()
    assert (await first).status_code == 200 and llm.calls == 1


async def test_cancelling_stops_the_model_and_leaves_nothing_behind(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    body = {"id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": pick(draft, "步长", "梯度噪声")}
    llm = hold()
    working = asyncio.create_task(client.post(f"/api/v1/regions/{region}/merges/apply", json=body))
    await llm.asked.wait()
    stopped = await call(client, "POST", f"/operations/{body['id']}/cancel")
    assert stopped["state"] == "cancelled" and llm.closed
    answer = await working
    assert answer.status_code == 409 and answer.json()["detail"]["code"] == "operation_cancelled"
    assert body["nodeId"] not in {node["id"] for node in await call(client, "GET", f"/regions/{region}/nodes")}
    # 停下来的可以再来一次；已经做成的，停也停不掉
    watch()
    made = await call(client, "POST", f"/regions/{region}/merges/apply", **body)
    late = await call(client, "POST", f"/operations/{body['id']}/cancel")
    assert (late["state"], late["resultId"]) == ("committed", made["id"])
    await call(client, "POST", f"/operations/{new_id()}/cancel", 404)


async def test_a_known_failure_says_so_and_can_be_tried_again(client):
    path, body, _ = (await paid_requests(client))["knowledge"]
    number = new_id()
    watch({"KNOWLEDGE_JSON": "这不是约定的格式"})
    await call(client, "POST", path, 422, **body, requestId=number)
    found = await call(client, "GET", f"/operations/{number}")
    assert (found["state"], found["errorCode"], found["resultId"]) == ("failed", "invalid_answer", None)
    watch()
    assert await call(client, "POST", path, **body, requestId=number)
    assert (await call(client, "GET", f"/operations/{number}"))["state"] == "committed"


async def test_a_restart_in_the_middle_leaves_an_honest_unknown(client):
    path, body, _ = (await paid_requests(client))["follow_ups"]
    llm, number = hold(), new_id()
    working = asyncio.create_task(client.post(f"/api/v1{path}", json={**body, "requestId": number}))
    await llm.asked.wait()
    await restart()
    assert (await call(client, "GET", f"/operations/{number}"))["state"] == "unknown"
    llm.go.set()
    await working
    again = await client.post(f"/api/v1{path}", json={**body, "requestId": number})
    assert again.status_code == 409 and again.json()["detail"]["code"] == "outcome_unknown"
    assert "收费" in again.json()["detail"]["message"] and llm.calls == 1
    assert await call(client, "POST", path, **body, requestId=new_id())  # 换个编号就是人自己决定再来


async def test_an_expired_preview_says_it_was_already_paid_for(client, monkeypatch):
    requests = await paid_requests(client)
    now = [1000.0]
    for drafts in (deps.abstraction_drafts, deps.merge_drafts, deps.follow_up_results):
        monkeypatch.setattr(drafts, "clock", lambda: now[0])
    numbers = {}
    for action in ("abstract", "follow_ups", "merge_points"):
        path, body, _ = requests[action]
        numbers[action] = new_id()
        await call(client, "POST", path, **body, requestId=numbers[action])
    now[0] += 15 * 60 + 1
    llm = watch()
    for action, number in numbers.items():
        path, body, _ = requests[action]
        gone = await client.post(f"/api/v1{path}", json={**body, "requestId": number})
        assert gone.status_code == 409 and gone.json()["detail"]["code"] == "preview_expired", action
        assert "再调用一次" in gone.json()["detail"]["message"]
        if action == "follow_ups":
            recalled = await call(client, "GET", f"{path}?requestId={number}&messageId={body['messageId']}", 409)
            assert recalled["detail"]["code"] == "preview_expired"
    assert llm.seen == []


async def test_nothing_private_is_kept_and_it_goes_away_with_the_region(client):
    region = await new_region(client, "登记")
    said = await ask(client, region["rootNodeId"], "一句只有我知道的话")
    await call(client, "POST", f"/nodes/{region['rootNodeId']}/knowledge", messageId=said["id"], requestId=new_id())
    await call(client, "POST", f"/nodes/{region['rootNodeId']}/knowledge", 404, messageId="不存在的消息")
    kept = await rows()
    assert [row["state"] for row in kept] == ["committed", "failed"] and "只有我知道" not in str(kept) and said["id"] not in str(kept)
    await call(client, "DELETE", f"/regions/{region['id']}")
    assert await rows() == []


@pytest.mark.parametrize("when", ["flush", "commit"])
async def test_done_and_saved_are_the_same_moment(client, monkeypatch, when):
    """结果没存进去，就不能登记成“做成了”。"""
    from infra.repositories import KnowledgeRepository
    from infra.unit_of_work import SQLAlchemyUnitOfWork

    path, body, region = (await paid_requests(client))["knowledge"]
    save, commit = KnowledgeRepository.save, SQLAlchemyUnitOfWork.commit

    async def broken(self, card):
        if when == "flush":
            raise RuntimeError("写不进去")
        await save(self, card)

        async def once(work):
            monkeypatch.setattr(SQLAlchemyUnitOfWork, "commit", commit)
            raise RuntimeError("写不进去")
        monkeypatch.setattr(SQLAlchemyUnitOfWork, "commit", once)

    monkeypatch.setattr(KnowledgeRepository, "save", broken)
    number = new_id()
    with pytest.raises(RuntimeError):
        await client.post(f"/api/v1{path}", json={**body, "requestId": number})
    found = await call(client, "GET", f"/operations/{number}")
    assert (found["state"], found["errorCode"]) == ("failed", "internal")
    assert [step["kind"] for step in await call(client, "GET", f"/regions/{region}/timeline")].count("knowledge") == 0
