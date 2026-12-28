"""临时 Mac 套接字、SQLite 和合成凭据。由 owner 管理会话，正式接入仍走独立受限接口。"""
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

from app import research, research_socket, sync_core
from app.main import app
from domain.mtl import canonical
from infra.db import get_db
from tests.test_research_region import BASE, seed

THREAD = "11111111-2222-4333-8444-555555555555"
LOCAL = {"host": "codex", "thread": THREAD}
TARGET = {**LOCAL, "alias": "local-a", "scope": "direct", "streamId": "synthetic-plant"}
ACCESS = {"alias": "local-a", "token": "only-temporary-local-example-" * 2}


@pytest.fixture
async def private(client, monkeypatch):
    monkeypatch.setattr(app.state, "research_owner", True, raising=False)
    monkeypatch.setattr(app.state, "research_online", False, raising=False)
    monkeypatch.setattr(research_socket, "AsyncSessionLocal", asynccontextmanager(app.dependency_overrides[get_db]))
    with TemporaryDirectory(dir="/tmp", prefix="mn-owner-") as folder:
        root = Path(folder) / ".deepmind-query" / "research"
        monkeypatch.setenv("HOME", folder)
        monkeypatch.setattr(research, "ROOT", root)
        monkeypatch.setattr(research, "CLIENTS", root / "clients")
        async with research_socket.research_socket(app):
            assert app.state.research_online
            sid = await seed(client)
            result = await client.post(f"{BASE}/{sid}/connect", json={
                "alias": TARGET["alias"], "client": "临时接入", "permissions": ["read", "append"], "days": 2,
            })
            pair = result.json()
            research.CLIENTS.mkdir(mode=0o700)
            path = research.CLIENTS / "local-a.json"
            path.write_text(canonical(ACCESS))
            path.chmod(0o600)
            auth = await asyncio.to_thread(research._send, {**ACCESS, "operation": "connection.pair",
                                                          "input": {"code": pair["code"]}})
            assert auth["ok"]
            url = f"{BASE}/{sid}/sync"
            response = await client.post(url, json={**LOCAL, "connectionId": pair["id"], "action": "bind",
                                                   "consent": True, "recovery": True})
            assert response.status_code == 200, response.text
            binding = await status(client, url)
            assert binding["checked"] == 3 and not binding["confirmed"] and not binding["lastReceipt"]
            yield url, {"bindingId": binding["id"], "connectionId": pair["id"]}


async def status(client, url):
    result = await client.get(url)
    assert result.status_code == 200, result.text
    assert THREAD not in result.text and ACCESS["token"] not in result.text and "excerpt" not in result.text
    row, = result.json()["bindings"]
    return row


async def run(action, **kwargs):
    result = await asyncio.to_thread(sync_core.execute, action, {**TARGET, **kwargs})
    assert result["ok"], result
    return result["result"]


def document():
    row = {"id": "entry4", "topic": "plant", "kind": "correction", "title": "水量修正",
           "summary": "按湿度调整", "links": [{"rel": "corrects", "to": "entry1"}],
           "source": {"turn": 4, "role": "user", "turnStartedAt": datetime.now(timezone.utc).isoformat(),
                      "excerpt": "合成短摘"}}
    return {"format": "mindnova-mtl", "version": "0.1", "sourceType": "external-dialogue",
            "streamId": "synthetic-plant", "visibility": "private", "title": "光照记录",
            "language": "zh", "topics": {"plant": "盆栽"}, "mode": "incremental",
            "batches": [{"batchId": "batch2", "previous": "batch1", "title": "修正", "changes": [row]}]}


async def test_real_owner_controls_stage_receipt_pause_and_unbind(client, private):
    url, args = private

    async def action(name, **extra):
        result = await client.post(url, json={**args, "action": name, **extra})
        assert result.status_code == 200, result.text

    await run("stage", turn=4, document=document())
    staged = await status(client, url)
    assert staged["pendingTurns"] == [4] and staged["pending"] == staged["staged"] == 1
    assert not staged["lastReceipt"] and staged["checked"] == 4 and staged["cursor"] == 3
    await action("flush")
    saved = await status(client, url)
    assert saved["lastReceipt"] and saved["lastAccepted"] == 1 and saved["pending"] == 0
    assert saved["confirmed"] == saved["cursor"] == 4 and saved["revision"] == 2
    await action("retry")
    assert (await status(client, url))["lastReceipt"] == saved["lastReceipt"]
    await action("exclude")
    assert (await status(client, url))["excludeNext"]
    await run("observe", turn=5)
    await run("unchanged", turn=6)
    await run("observe", turn=8)
    progress = await status(client, url)
    assert progress["excluded"] == 1 and progress["gaps"] == [7, 8] and progress["checked"] == 6
    await action("exclude", turn=7)
    await action("pause")
    for verb in ("pause", "resume"):
        response = await client.post(f"{BASE}/connections/{args['connectionId']}", json={"action": verb})
        assert response.json() == {"ok": True}
        suspended = await status(client, url)
        assert suspended["paused"] and suspended["connectionPaused"] == (verb == "pause")
    await action("resume")
    assert not (await status(client, url))["paused"]
    await action("unbind")
    assert (await client.get(url)).json()["bindings"] == []
    detail = (await client.get(url.removesuffix("/sync"))).json()
    assert detail["revision"] == 2 and detail["receipts"][-1]["receipt"] == saved["lastReceipt"]


@pytest.mark.parametrize("source", ["owner", "external", "withdraw"])
async def test_revoke_forgets_waiting_material(client, private, source):
    url, args = private
    await run("stage", turn=4, document=document())
    assert (await status(client, url))["pending"] == 1
    if source == "owner":
        response = await client.post(f"{BASE}/connections/{args['connectionId']}", json={"action": "revoke"})
        assert response.json() == {"ok": True}
    elif source == "external":
        revoked = await asyncio.to_thread(research._send, {**ACCESS, "operation": "connection.revoke"})
        assert revoked == {"ok": True, "result": {"status": "revoked"}}
    else:
        response = await client.post(url.removesuffix("sync") + "withdraw", json={"revision": 1})
        assert response.json() == {"ok": True}
    assert not await asyncio.to_thread(sync_core.owner_list)
    if source == "withdraw":
        assert (await client.get(url)).status_code == 404
    else:
        assert (await client.get(url)).json()["bindings"] == []
        assert (await client.get(url.removesuffix("/sync"))).json()["revision"] == 1
