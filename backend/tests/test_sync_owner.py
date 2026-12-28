"""本机研究管理仅显示所选连接可见的进度。临时 SQLite、合成配对、隔离队列。"""
import asyncio
from datetime import datetime

import pytest

from app import sync_owner
from app.deps_study import get_research
from app.main import app
from domain.mtl import Invalid
from infra.db import get_db
from services.research_gateway import ResearchGateway
from tests.test_research_region import BASE, seed


class LocalQueue:
    def __init__(self):
        self.rows = []
        self.calls = []
        self.expiry = ""

    def owner_list(self):
        self.calls.append("list")
        return self.rows

    def execute(self, action, args):
        self.calls.append((action, args))
        self.rows.append({
            "id": "synthetic-binding", "alias": args["alias"], "streamId": args["streamId"],
            "thread": args["thread"], "host": args["host"], "threadTag": "abc123abc123",
            "state": "active", "expiresAt": self.expiry, "observed": 8, "checked": 5,
            "confirmed": 4, "gaps": [6, 8], "pending": 1, "staged": 1, "excluded": 0,
            "recovery": args["recovery"], "lastReceipt": "sample-receipt", "lastAccepted": 1,
            "lastSuccess": "2026-01-10T09:00:00Z", "error": "PRIVATE", "token": "PRIVATE",
        })
        return {"ok": True, "result": self.rows[-1]}

    def owner_control(self, bid, action, turn):
        self.calls.append((bid, action, turn))
        return {"other": "PRIVATE"}

    def owner_connection(self, alias, action, expires):
        self.calls.append((alias, action, expires))


@pytest.fixture(autouse=True)
def queue(monkeypatch):
    monkeypatch.setattr(app.state, "research_owner", True, raising=False)
    monkeypatch.setattr(app.state, "research_online", True, raising=False)
    instance = LocalQueue()
    monkeypatch.setattr(sync_owner, "_core", lambda: instance)
    return instance


async def paired(client, queue, permissions=("read", "append"), complete=True):
    sid = await seed(client)
    pair = (await client.post(f"{BASE}/{sid}/connect", json={
        "alias": "sample-a", "client": "合成", "permissions": list(permissions), "days": 2,
    })).json()
    if complete:
        async for session in app.dependency_overrides[get_db]():
            gateway = ResearchGateway(get_research(session))
            result = await gateway.call({"operation": "connection.pair", "input": {"code": pair["code"]},
                                         "alias": "sample-a", "token": "test-only-local-credential-" * 2})
            queue.expiry = result["connection"]["expiresAt"]
    return f"{BASE}/{sid}/sync", {
        "connectionId": pair["id"], "action": "bind", "host": "codex", "thread": "11111111-2222-4333-8444-555555555555",
        "consent": True, "recovery": False,
    }


async def test_only_owner_can_explicitly_bind(client, queue):
    url, body = await paired(client, queue)
    app.state.research_owner = False
    assert (await client.get(url)).status_code == 404
    assert (await client.post(url, json=body)).status_code == 404
    app.state.research_owner = True
    for invalid in ({"consent": False}, {"consent": 1}, {"recovery": "true"}, {"alias": "elsewhere"},
                    {"streamId": "elsewhere"}, {"host": "fake"}, {"thread": "invalid-thread"},
                    {"thread": "00000000-0000-0000-0000-000000000000"}, {"thread": "title with spaces"}, {"scope": "all"}, {"turn": 1}):
        assert (await client.post(url, json={**body, **invalid})).status_code == 422
    assert not queue.calls
    response = await client.post(url, json=body)
    assert response.status_code == 200 and body["thread"] not in response.text
    assert queue.calls == [("bind", {"alias": "sample-a", "streamId": "synthetic-plant", "host": "codex",
            "thread": body["thread"], "scope": "direct", "consent": True, "recovery": False})]


@pytest.mark.parametrize("scopes,complete", [(("read",), True), (("append",), True), (("read", "append"), False)])
async def test_bind_requires_one_paired_reader_writer(client, queue, scopes, complete):
    url, body = await paired(client, queue, scopes, complete)
    assert (await client.post(url, json=body)).status_code == 403
    assert (await client.get(url)).json()["bindings"] == []
    assert not queue.calls


async def test_projection_filters_source_lifetime_and_body(client, queue):
    url, body = await paired(client, queue)
    assert (await client.post(url, json=body)).status_code == 200
    for extra in ({"streamId": "elsewhere"}, {"alias": "elsewhere"}, {"expiresAt": "2030-05-02T20:20:20Z"},
                  {"expiresAt": "bad"}, {"state": "unbound"}):
        queue.rows.append({**queue.rows[0], **extra, "id": "unrelated"})
    result = await client.get(url)
    assert result.headers["cache-control"] == "private, no-store"
    row, = result.json()["bindings"]
    assert row["connectionId"] == body["connectionId"] and row["gaps"] == [6, 8]
    assert row["observed"] == 8 and row["confirmed"] == 4 and row["checked"] == 5
    assert row["mode"] == "on_demand" and not row["recovery"] and row["gapCount"] == 2
    assert all(secret not in result.text for secret in ("unrelated", body["thread"], "PRIVATE", "elsewhere"))
    action = {"connectionId": body["connectionId"], "bindingId": "unrelated", "action": "resume"}
    assert (await client.post(url, json=action)).status_code == 404
    assert queue.calls[-1] == "list"


async def test_offline_pause_single_exclusion_and_recovery(client, queue):
    url, body = await paired(client, queue)
    assert (await client.post(url, json=body)).status_code == 200
    args = {"connectionId": body["connectionId"], "bindingId": queue.rows[0]["id"]}
    app.state.research_online = False
    for action in ("pause", "exclude", "unbind"):
        result = await client.post(url, json={**args, "action": action})
        assert result.status_code == 200 and "PRIVATE" not in result.text
        assert queue.calls[-1] == (args["bindingId"], action, None)
    for action in ("resume", "retry", "flush"):
        assert (await client.post(url, json={**args, "action": action})).status_code == 503
    assert (await client.post(url, json=body)).status_code == 503
    app.state.research_online = True
    for action in ("resume", "retry", "flush"):
        assert (await client.post(url, json={**args, "action": action})).status_code == 200
    for extra in ({"action": "exclude", "turn": True}, {"action": "pause", "turn": 5}, {"action": "overwrite"}):
        assert (await client.post(url, json={**args, **extra})).status_code == 422
    assert (await client.post(url, json={**args, "action": "exclude", "turn": 5})).status_code == 200
    assert queue.calls[-1] == (args["bindingId"], "exclude", 5)


async def test_pair_controls_update_same_lifetime_only(client, queue):
    url, body = await paired(client, queue)
    await client.post(url, json=body)
    controls = f"{BASE}/connections/{body['connectionId']}"
    expires = datetime.fromisoformat(queue.expiry).replace(tzinfo=None).isoformat() + "Z"
    for action in ("pause", "resume", "revoke"):
        result = await client.post(controls, json={"action": action})
        assert result.json() == {"ok": True}
        assert queue.calls[-1] == ("sample-a", action, expires)
        if action == "pause":
            assert (await client.get(url)).json()["bindings"][0]["state"] == "paused"
            assert (await client.post(url, json=body)).status_code == 403
    assert (await client.get(url)).json()["bindings"] == []
    assert (await client.post(url, json=body)).status_code == 403
    assert (await client.get(url.removesuffix("/sync"))).json()["revision"] == 1


async def test_withdraw_denied_until_revision_matches(client, queue):
    url, _ = await paired(client, queue)
    target = url.removesuffix("sync") + "withdraw"
    assert (await client.post(target, json={"revision": 5})).status_code == 409
    assert not queue.calls
    assert (await client.post(target, json={"revision": 1})).status_code == 200
    assert queue.calls[-1][:2] == ("sample-a", "revoke")
    assert (await client.get(url)).status_code == 404


async def test_fail_closed_without_leaking_raw_error_or_undoing_revoke(client, queue):
    url, body = await paired(client, queue)
    loop = asyncio.get_running_loop()

    def fail(*args):
        # 反向回到服务端循环证明本机命令不会堵塞事件处理。
        asyncio.run_coroutine_threadsafe(asyncio.sleep(0), loop).result(timeout=1)
        raise Invalid("PRIVATE PATH", "PRIVATE TOKEN", "conflict")

    queue.execute = queue.owner_connection = fail
    result = await client.post(url, json=body)
    assert result.status_code == 409 and "PRIVATE" not in result.text
    result = await client.post(f"{BASE}/connections/{body['connectionId']}", json={"action": "revoke"})
    assert result.json() == {"ok": True, "syncWarning": True}
    assert (await client.post(url, json=body)).status_code == 403


async def test_retry_terminal_revoke_once_after_busy(client, queue):
    _, body = await paired(client, queue)
    calls = []

    def current_writer(*args):
        calls.append(args)
        if len(calls) == 1:
            raise Invalid("待办", "写入中", "busy")

    queue.owner_connection = current_writer
    result = await client.post(f"{BASE}/connections/{body['connectionId']}", json={"action": "revoke"})
    assert result.json() == {"ok": True}
    assert len(calls) == 2 and calls[0] == calls[1] and calls[0][:2] == ("sample-a", "revoke")
