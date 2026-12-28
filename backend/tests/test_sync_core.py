"""合成资料、临时 HOME、真实 Unix socket 和内存研究库。断线只在本用例中注入。"""
import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
from types import SimpleNamespace

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import research, research_socket, sync_core
from app.sync_store import database
from domain.mtl import canonical
from infra.repositories.research import ResearchRepository
from services.research_service import ResearchService

BASE = dict(host="garden", scope="direct", thread="origin-test-only", alias="garden", streamId="spring")
TOKEN = "local-synthetic-credential-for-this-test-only"
QUOTE = "只在临时花圃里出现的短摘"


def material(n, *, previous="seed", kind="correction", role="user", rel="corrects", target="leaf1"):
    row = dict(id=f"leaf{n}", topic="light", title="对照观察", summary="降低人工光照", kind=kind,
               source=dict(role=role, turn=n, turnStartedAt=datetime.now(timezone.utc).isoformat(), excerpt=QUOTE),
               links=[] if n == 1 else [dict(rel=rel, to=target)])
    return dict(format="mindnova-mtl", version="0.1", streamId="spring", title="花圃", mode="incremental",
                visibility="private", language="zh", sourceType="external-dialogue", topics={"light": "日照"},
                batches=[dict(batchId="seed" if n == 1 else f"day{n}", previous=previous if n != 1 else None,
                              title="春季", changes=[row])])


async def raw(action, **data):
    return await asyncio.to_thread(sync_core.execute, action, {**BASE, **data})


async def run(action, **data):
    reply = await raw(action, **data)
    assert reply["ok"], reply
    return reply["result"]


async def seed(service, doc, request, stream=None):
    data = {"document": doc, **({"stream": stream} if stream else {})}
    preview = await service.preview(data)
    return await service.apply(dict(**data, requestId=request, preview=preview["preview"], base=preview["base"]))


@pytest.fixture
async def local(db, monkeypatch):
    with tempfile.TemporaryDirectory(prefix="mn-sync-", dir="/tmp") as home:
        monkeypatch.setenv("HOME", home)
        root = Path(home) / ".deepmind-query" / "research"
        monkeypatch.setattr(research, "ROOT", root)
        monkeypatch.setattr(research, "CLIENTS", root / "clients")
        monkeypatch.setattr(research_socket, "AsyncSessionLocal", async_sessionmaker(bind=db.bind, expire_on_commit=False))
        app = SimpleNamespace(state=SimpleNamespace(research_owner=True))
        service = ResearchService(ResearchRepository(db))
        initial = await seed(service, material(1, kind="proposal", role="assistant"), "initial")
        pair = await service.connect(initial["id"], dict(alias="garden", client="花圃", permissions=["read", "append"], days=1))
        async with research_socket.research_socket(app):
            assert app.state.research_online and Path.home() == Path(home)
            research.CLIENTS.mkdir(mode=0o700)
            client = research.CLIENTS / "garden.json"
            profile = {"alias": "garden", "token": TOKEN}
            client.write_text(canonical(profile))
            client.chmod(0o600)
            reply = await asyncio.to_thread(research._send, dict(**profile, operation="connection.pair", input={"code": pair["code"]}))
            assert reply["ok"]
            yield SimpleNamespace(root=root, client=client, service=service, stream=initial["id"], connection=pair["id"])


@pytest.fixture
async def bound(local):
    local.binding = await run("bind", consent=True, recovery=True)
    local.db = local.root / "sync" / "queue.db"
    return local


async def test_real_route_uses_continuation_no_change_and_replay(bound):
    first = bound.binding
    assert first["cursor"] == first["observed"] == 1 and first["confirmed"] == 0
    assert first["head"] == "seed" and first["mode"] == "on_demand"
    assert sync_core.find_target("garden", BASE["thread"])["id"] == first["id"]
    assert bound.db.stat().st_mode & 0o777 == 0o600 and bound.db.parent.stat().st_mode & 0o777 == 0o700
    doc = material(2)
    ready = await run("submit", turn=2, document=doc)
    assert ready["confirmed"] == ready["checked"] == ready["revision"] == 2
    assert ready["accepted"] == ready["lastAccepted"] == 1 and ready["lastReceipt"]
    duplicate = await run("submit", turn=2, document=doc)
    assert duplicate["accepted"] == 0 and duplicate["lastReceipt"] == ready["lastReceipt"]
    empty = await run("unchanged", turn=3)
    assert empty["observed"] == empty["checked"] == 3 and empty["confirmed"] == empty["cursor"] == 2
    stored = await bound.service.detail(bound.stream)
    assert stored["revision"] == 2 and stored["document"]["batches"][-1] == doc["batches"][0]
    for needle in (TOKEN, QUOTE, BASE["thread"]):
        assert needle.encode() not in bound.db.read_bytes()
        assert needle not in (bound.root / "activity.jsonl").read_text()
        assert needle not in canonical(sync_core.owner_list())


async def test_only_bound_source_and_matched_original_pair(bound):
    for override in ({"thread": "fork"}, {"scope": "child"}, {"streamId": "other"}, {"alias": "other"},
                     {"bindingId": "old-token"}, {"host": "other"}):
        response = await raw("submit", turn=2, document=material(2), **override)
        assert not response["ok"]
    assert not (await raw("bind", consent=True, recovery=True, thread="fork"))["ok"]
    assert not (await raw("bind", consent=True, recovery=True, alias="other"))["ok"]
    assert not (await raw("submit", turn=2, document={**material(2), "secret": QUOTE}))["ok"]
    assert not (await raw("submit", turn=2, document={**material(2), "streamId": "other"}))["ok"]
    assert not (await raw("submit", turn=2, document=material(3)))["ok"]
    assert not (await raw("submit", turn=2, document=material(2, role="assistant", kind="decision")))["ok"]
    assert (await run("status"))["observed"] == 1
    assert QUOTE.encode() not in bound.db.read_bytes()
    await run("stage", turn=2, document=material(2))
    bound.client.write_text(canonical(dict(alias="garden", token=TOKEN + "changed")))
    assert (await raw("flush"))["code"] == "denied"
    assert QUOTE.encode() not in bound.db.read_bytes() and sync_core.owner_list()[0]["state"] == "denied"


async def test_holes_do_not_advance_early_and_earlier_stage_goes_first(bound):
    later = await run("submit", turn=4, document=material(4, previous="day2", kind="rejection",
                                                      target="leaf2", rel="rejects"))
    assert later["checked"] == 1 and later["gaps"] == [2, 3] and later["pendingTurns"] == [4]
    skipped = await run("unchanged", turn=3)
    assert skipped["gaps"] == [2] and skipped["revision"] == 1
    doc = material(2, kind="proposal", role="assistant", rel="extends")
    doc["batches"][0]["changes"][0]["source"]["turnStartedAt"] = (
        datetime.fromisoformat((await bound.service.detail(bound.stream))["document"]["batches"][0]["changes"][0]
                               ["source"]["turnStartedAt"])).isoformat()
    queued = await run("stage", turn=2, document=doc)
    assert queued["checked"] == 4 and queued["pending"] == 2 and queued["staged"] == 1
    sent = await run("flush")
    assert sent["accepted"] == 2 and sent["confirmed"] == 4 and sent["revision"] == 3
    assert sent["cursor"] == 3 and sent["pending"] == 0


async def test_lost_response_retrieved_before_retry(bound, monkeypatch):
    original, calls = research._send, []

    def lose(packet):
        calls.append(packet["operation"])
        result = original(packet)
        if packet["operation"] == "research.apply":
            assert result["ok"]
            raise ConnectionResetError
        return result

    monkeypatch.setattr(research, "_send", lose)
    pending = await run("submit", turn=2, document=material(2))
    assert pending["state"] == "offline" and pending["waitingReceipt"] == 1 and pending["confirmed"] == 0
    count = len(calls)
    stored = await bound.service.detail(bound.stream)
    assert stored["revision"] == 2
    repaired = await run("retry")
    assert calls[count] == "research.receipt" and calls.count("research.apply") == 1
    assert repaired["recovered"] == 1 and repaired["accepted"] == 0
    assert repaired["lastReceipt"] == stored["receipts"][-1]["receipt"]
    assert repaired["confirmed"] == 2 and repaired["pending"] == 0 and QUOTE.encode() not in bound.db.read_bytes()


async def test_offline_no_automatic_spin_and_retain_original_id(bound, monkeypatch):
    calls = []

    def offline(packet):
        calls.append(packet["operation"])
        raise FileNotFoundError

    doc = material(2)
    with monkeypatch.context() as patch:
        patch.setattr(research, "_send", offline)
        waiting = await run("submit", turn=2, document=doc)
        assert waiting["pending"] == 1 and waiting["state"] == "offline"
        await run("unchanged", turn=3)
        assert calls == ["capabilities.describe"]
    queued_id = waiting["queue"][0]["requestId"]
    sent = await run("retry")
    assert sent["lastRequest"] == queued_id and sent["accepted"] == 1 and sent["checked"] == 3


async def test_event_only_race_interrupt_and_replacement(bound):
    token = "d" * 32
    first, second = await asyncio.gather(*(run("observe", turnId=token, event=e) for e in ("start", "stop")))
    assert first["unresolved"] == second["unresolved"] == 1
    late = await run("observe", turnId=token, event="start")
    assert late["unassignedTurns"][0]["event"] == "stop"
    await run("observe", turnId=token, event="interrupt")
    assert not (await raw("unchanged", turn=2, turnId=token))["ok"]
    await run("observe", turn=2, turnId=token, sourceVersion=2)
    old = await run("observe", turnId=token, event="interrupt")
    assert old["gaps"] == [2] and old["unresolved"] == 0
    checked = await run("unchanged", turn=2, turnId=token, sourceVersion=2)
    assert checked["checked"] == 2
    assert not (await raw("unchanged", turn=3, turnId=token))["ok"]


async def test_conflicting_writer_never_rebases_automatically(bound):
    staged = await run("stage", turn=2, document=material(2))
    other = material(3)
    await seed(bound.service, other, "other-author", bound.stream)
    waiting = await run("flush")
    assert waiting["state"] == "conflict" and waiting["queue"] == staged["queue"]
    assert waiting["confirmed"] == 0 and waiting["pending"] == 1
    assert (await run("retry"))["state"] == "conflict"
    assert (await bound.service.detail(bound.stream))["document"]["batches"][-1] == other["batches"][0]


async def test_no_recovery_never_spools_material(local, monkeypatch):
    await run("bind", consent=True)
    assert (await raw("stage", turn=2, document=material(2)))["code"] == "denied"
    doc = material(2)
    with monkeypatch.context() as patch:
        patch.setattr(research, "_send", lambda packet: (_ for _ in ()).throw(ConnectionRefusedError()))
        pending = await run("submit", turn=2, document=doc)
    assert pending["gaps"] == [2] and pending["pending"] == 0
    assert QUOTE.encode() not in (local.root / "sync" / "queue.db").read_bytes()
    await run("retry")
    assert (await run("submit", turn=2, document=doc))["accepted"] == 1


async def test_pause_exclusion_resume_credential_scope_expiry_and_revocation(bound):
    sid, until = bound.binding["id"], bound.binding["expiresAt"]
    await asyncio.to_thread(sync_core.owner_control, sid, "pause")
    sync_core.owner_connection("garden", "pause", until)
    sync_core.owner_connection("garden", "resume", until)
    paused = await run("status")
    assert paused["state"] == "paused" and paused["paused"] and not paused["connectionPaused"]
    doc = material(3)
    await run("submit", turn=3, document=doc)
    assert QUOTE.encode() not in bound.db.read_bytes()
    await run("resume")
    assert (await run("submit", turn=2, document=material(2)))["excludedTurn"]
    after = await run("submit", turn=3, document=doc)
    assert after["excludedTurn"] and after["excluded"] == 2 and after["revision"] == 1
    await run("exclude")
    assert (await run("submit", turn=4, document=material(4)))["excludedTurn"]
    staged = await run("stage", turn=5, document=material(5))
    assert staged["pendingTurns"] == [5]
    await asyncio.to_thread(sync_core.owner_control, sid, "exclude", 5)
    assert QUOTE.encode() not in bound.db.read_bytes()
    assert (await run("submit", turn=6, document=material(6)))["confirmed"] == 6
    await run("stage", turn=7, document=material(7, previous="day6"))
    sync_core.owner_connection("garden", "revoke", "2026-01-01T00:00:00Z")
    assert sync_core.owner_list()
    sync_core.owner_connection("garden", "revoke", until)
    assert not sync_core.owner_list() and QUOTE.encode() not in bound.db.read_bytes()
    assert (await bound.service.detail(bound.stream))["revision"] == 2


async def test_queued_content_removed_after_retention_or_expiry(bound):
    await run("stage", turn=2, document=material(2))
    with database(write=True) as store:
        state = store.find(alias="garden")
        state["turns"]["2"]["at"] -= 8 * 24 * 60 * 60
        store.save(state)
    assert sync_core.owner_list()[0]["gaps"] == [2]
    assert QUOTE.encode() not in bound.db.read_bytes()
    await run("stage", turn=2, document=material(2))
    with database(write=True) as store:
        state = store.find(alias="garden")
        state["expiresAt"] = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        store.save(state)
    assert sync_core.owner_list()[0]["state"] == "expired"
    assert QUOTE.encode() not in bound.db.read_bytes()
    assert not sync_core.find_target("garden", BASE["thread"])
    assert sync_core.find_target("garden", BASE["thread"], inactive=True)
    assert (await raw("retry"))["code"] == "denied"
    assert (await run("unbind"))["state"] == "unbound" and sync_core.owner_list() == []


async def test_actual_private_connection_revocation_removes_pending(bound):
    await run("stage", turn=2, document=material(2))
    packet = {"operation": "connection.revoke", "alias": "garden", "token": TOKEN}
    assert (await asyncio.to_thread(research._send, packet))["ok"]
    assert sync_core.owner_list() == [] and QUOTE.encode() not in bound.db.read_bytes()
    assert (await raw("unchanged", turn=2))["code"] == "unbound"


async def test_tip_reads_only_tail_while_older_views_keep_earlier_topics(bound, monkeypatch):
    second = material(2)
    second["topics"]["soil"] = "后来的土壤主题"
    second["batches"][0]["changes"][0]["topic"] = "soil"
    assert (await run("submit", turn=2, document=second))["accepted"] == 1
    packet = {"operation": "research.changes", "alias": "garden", "token": TOKEN}
    old = await asyncio.to_thread(research._send, {**packet, "input": {"at": "seed"}})
    assert "soil" not in old["result"]["continuation"]["header"]["topics"]
    assert not (await asyncio.to_thread(research._send, {**packet, "input": {"at": "seed", "headOnly": True}}))["ok"]
    old_count = 0

    async def full_read(*args):
        nonlocal old_count
        old_count += 1
        raise AssertionError("续写查询不应读取整条流")

    monkeypatch.setattr(ResearchRepository, "get", full_read)
    tip = await asyncio.to_thread(research._send, {**packet, "input": {"headOnly": True}})
    assert old_count == 0 and tip["ok"] and tip["result"]["items"] == []
    assert tip["result"]["continuation"]["header"]["topics"]["soil"] == "后来的土壤主题"
    assert tip["result"]["continuation"]["lastTurn"] == 2 and QUOTE not in canonical(tip)


async def test_ambiguous_missing_receipt_never_resubmits_and_pause_only_queries(bound, monkeypatch):
    original, calls = research._send, []

    def fail(packet):
        calls.append(packet["operation"])
        if packet["operation"] == "research.apply":
            raise TimeoutError
        if packet["operation"] == "research.receipt":
            return {"ok": False, "code": "unavailable"}
        return original(packet)

    with monkeypatch.context() as patch:
        patch.setattr(research, "_send", fail)
        pending = await run("submit", turn=2, document=material(2))
        assert pending["waitingReceipt"] == 1
        retry = await run("retry")
        assert retry["waitingReceipt"] == 1 and calls[-1] == "research.receipt"
        assert calls.count("research.apply") == 1
    paused = await run("pause")
    assert paused["state"] == "paused" and paused["waitingReceipt"] == 0 and paused["pending"] == 1
    assert (await bound.service.detail(bound.stream))["revision"] == 1
    await run("resume")
    sent = await run("retry")
    assert sent["lastRequest"] == pending["queue"][0]["requestId"] and sent["confirmed"] == 2
