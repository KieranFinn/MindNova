"""会花钱的请求先登记再发：同一个编号只做一次，断了线、重启过，都说得清做到了哪一步。"""

import asyncio

import pytest
from sqlalchemy import text

import app.deps as deps
from app.deps import get_llm_client
from app.main import app
from infra.db import get_db, init_db
from infra.llm_client import FakeLLMClient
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


class Held(FakeLLMClient):
    """说第一个字之前停住，等人放行。"""

    def __init__(self):
        super().__init__(chunk_delay=0)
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
    llm, number = watch(), new_id()
    bodies = [(await client.post(f"/api/v1/regions/{region}/analysis/bigbang", json={"requestId": number})).text for _ in range(2)]
    assert len(llm.seen) == 1 and all("event: report" in body for body in bodies)
    report = await call(client, "GET", f"/regions/{region}/analysis/bigbang")
    assert (await call(client, "GET", f"/operations/{number}"))["resultId"] == report["id"]
    made = await merge(client, region, a, b)
    done = await call(client, "GET", f"/operations/{made['id']}")
    assert (done["action"], done["state"], done["resultId"]) == ("merge", "committed", made["id"])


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
