"""跨调用的同步边界。全部使用 test_sync_core 提供的临时 HOME 和内存资料。"""
import asyncio
from copy import deepcopy

from app import research, sync_core
from domain.mtl import canonical
from tests.test_sync_core import BASE, QUOTE, TOKEN, bound, local, material, raw, run  # noqa: F401


async def _status(turn):
    packet = {"operation": "context.resolve", "alias": "garden", "token": TOKEN,
              "input": {"intent": "对照观察", "topic": "light", "throughTurn": turn, "limit": 12, "budget": 6000}}
    answer = await asyncio.to_thread(research._send, packet)
    assert answer["ok"] and answer["result"]["modelCalls"] == 0
    return {item["id"]: item["status"] for item in answer["result"]["items"]}


async def test_two_proposals_then_accept_only_one_and_reject_the_other(bound):
    proposals = material(2, kind="proposal", role="assistant", rel="extends")
    changes = proposals["batches"][0]["changes"]
    changes.append({**deepcopy(changes[0]), "id": "other-light", "summary": "只调高度，保留灯光强度"})
    assert (await run("stage", turn=2, document=proposals))["staged"] == 1
    decide = material(3, previous="day2", kind="decision", rel="adopts", target="leaf2")
    first = await run("submit", turn=3, document=decide)
    assert first["accepted"] == 3 and first["lastAccepted"] == 1 and first["cursor"] == 4
    assert first["checked"] == first["confirmed"] == 3
    denial = material(4, previous="day3", kind="rejection", rel="rejects", target="other-light")
    denial["batches"][0]["changes"][0]["summary"] = "灯架高度固定，撤回调高的提议"
    assert (await run("submit", turn=4, document=denial))["accepted"] == 1
    early, approved, latest = await _status(2), await _status(3), await _status(4)
    assert early["leaf2"] == early["other-light"] == "proposal"
    assert approved["leaf2"] == "adopted" and approved["other-light"] == "proposal"
    assert latest["leaf2"] == "adopted" and latest["other-light"] == "rejected"


async def test_duplicate_parallel_semantic_submissions_are_atomic(bound):
    doc = material(2)
    responses = await asyncio.gather(*(run("submit", turn=2, document=doc) for _ in range(5)))
    assert sum(item["accepted"] for item in responses) == 1
    assert len({item["lastReceipt"] for item in responses}) == 1
    assert (await bound.service.detail(bound.stream))["revision"] == 2
    assert QUOTE.encode() not in bound.db.read_bytes()


async def test_exclude_cannot_delete_receipted_material_even_if_first_reply_lost(bound, monkeypatch):
    original = research._send

    def fail(packet):
        response = original(packet)
        if packet["operation"] == "research.apply":
            raise ConnectionResetError
        return response

    with monkeypatch.context() as patch:
        patch.setattr(research, "_send", fail)
        assert (await run("submit", turn=2, document=material(2)))["waitingReceipt"] == 1
    result = await run("exclude", turn=2)
    assert result["recovered"] == 1 and result["confirmed"] == 2 and not result["excluded"]
    assert (await raw("exclude", turn=2))["code"] == "conflict"
    assert (await bound.service.detail(bound.stream))["revision"] == 2


async def test_source_version_replaces_only_uncommitted_material(bound):
    original = material(2, kind="proposal", role="assistant", rel="extends")
    prior = await run("stage", turn=2, document=original)
    amended = material(2)
    assert (await raw("stage", turn=2, document=amended))["code"] == "conflict"
    updated = await run("stage", turn=2, document=amended, sourceVersion=2)
    assert prior["queue"][0]["requestId"] != updated["queue"][0]["requestId"]
    assert (await raw("submit", turn=2, document=original))["code"] == "conflict"
    out = await run("flush")
    assert out["accepted"] == 1 and out["lastRequest"] == updated["queue"][0]["requestId"]
    assert (await raw("submit", turn=2, document=original, sourceVersion=3))["code"] == "conflict"


async def test_pause_without_hook_timestamp_still_protected(bound):
    await run("pause")
    unobserved = material(2)
    await run("resume")
    assert (await raw("submit", turn=2, document=unobserved))["code"] == "denied"
    assert QUOTE.encode() not in bound.db.read_bytes()
    saved = await run("submit", turn=3, document=material(3))
    assert saved["excluded"] == 1 and saved["confirmed"] == 3 and saved["accepted"] == 1
    assert (await run("submit", turn=2, document=unobserved))["excludedTurn"]


async def test_invalid_local_permissions_fail_before_any_attempt(bound, monkeypatch):
    def forbid(packet):
        raise AssertionError("错误权限时不得向接入端发出请求")

    monkeypatch.setattr(research, "_send", forbid)
    bound.db.chmod(0o644)
    assert (await raw("status"))["code"] == "denied"
    bound.db.chmod(0o600)
    bound.client.chmod(0o644)
    assert (await raw("submit", turn=2, document=material(2)))["code"] == "denied"
    assert QUOTE.encode() not in bound.db.read_bytes()
    assert TOKEN not in canonical(sync_core.owner_list())


async def test_pending_probe_does_not_accept_unattributed_material(bound):
    token = "a" * 32
    await run("exclude")
    assert not (await run("observe", turnId=token))["eligible"]
    response = await raw("stage", turn=2, document=material(2))
    assert not response["ok"] and QUOTE.encode() not in bound.db.read_bytes()
    await run("exclude", turn=2, turnId=token)
    assert (await run("stage", turn=2, document=material(2)))["excludedTurn"]
    assert QUOTE.encode() not in bound.db.read_bytes()


async def test_unknown_receipt_keeps_original_id_after_an_unconfirmed_exclusion(bound, monkeypatch):
    original = research._send

    def fail(packet):
        if packet["operation"] in ("research.apply", "research.receipt"):
            raise ConnectionResetError
        return original(packet)

    with monkeypatch.context() as patch:
        patch.setattr(research, "_send", fail)
        assert (await run("submit", turn=2, document=material(2)))["waitingReceipt"] == 1
        result = await run("exclude", turn=2)
        assert result["excluded"] == 1 and result["waitingReceipt"] == 1
        assert QUOTE.encode() not in bound.db.read_bytes()
    checked = await run("retry")
    assert checked["confirmed"] == checked["waitingReceipt"] == 0 and checked["excluded"] == 1
    assert (await bound.service.detail(bound.stream))["revision"] == 1


async def test_replaying_an_old_turn_preserves_original_and_latest_receipts(bound):
    doc = material(2)
    initial = await run("submit", turn=2, document=doc)
    newer = await run("submit", turn=3, document=material(3, previous="day2", target="leaf2"))
    replay = await run("submit", turn=2, document=doc)
    assert replay["replayed"] and replay["accepted"] == 0 and replay["originalAccepted"] == 1
    assert replay["receipt"] == initial["receipt"] != replay["lastReceipt"] == newer["receipt"]
    assert replay["requestId"] == initial["requestId"] and replay["lastRequest"] == newer["requestId"]


async def test_unmatched_stop_never_consumes_next_prompt_exclusion(bound):
    await run("exclude")
    late = await run("observe", event="stop", turnId="a" * 32)
    assert late["excludeNext"] and not late["eligible"]
    current = await run("observe", event="start", turnId="b" * 32)
    assert not current["eligible"] and not current["excludeNext"]
    assert all(row["excluded"] for row in current["unassignedTurns"])
    for n, token in enumerate(("a" * 32, "b" * 32), 2):
        result = await run("submit", turnId=token, turn=n, document=material(n))
        assert result["excludedTurn"] and result["pending"] == 0
    assert QUOTE.encode() not in bound.db.read_bytes()


async def test_late_interrupt_does_not_invalidate_receipt_but_reopens_unconfirmed_turn(bound):
    doc = material(2)
    saved = await run("submit", turn=2, document=doc)
    await run("observe", turn=2, event="interrupt")
    replay = await run("submit", turn=2, document=doc)
    assert replay["receipt"] == saved["receipt"] and replay["accepted"] == 0
    await run("unchanged", turn=3)
    unresolved = await run("observe", turn=3, event="interrupt")
    assert unresolved["checked"] == 2 and unresolved["gaps"] == [3]


async def test_paused_anonymous_turn_closes_only_after_confirmed_new_input(bound):
    old, fresh = "1" * 32, "2" * 32
    await run("pause")
    assert not (await run("observe", turnId=old, event="start"))["eligible"]
    await run("observe", turnId=old, event="stop")
    await run("resume")
    denied = await raw("submit", turn=3, document=material(3))
    assert denied["code"] == "conflict" and QUOTE.encode() not in bound.db.read_bytes()
    new = await run("observe", turnId=fresh, event="start")
    assert new["eligible"] and new["unresolved"] == 2
    accepted = await run("submit", turn=3, turnId=fresh, document=material(3))
    assert accepted["accepted"] == 1 and accepted["confirmed"] == 3 and accepted["pending"] == 0
    assert accepted["excludedEvents"] == 1 and not accepted["unresolved"]
    late = await run("observe", turnId=old, event="start", sourceVersion=2)
    assert not late["eligible"] and not late["unresolved"]
    repeated = await run("submit", turnId=old, turn=4, sourceVersion=2, document=material(4, previous="day3"))
    assert repeated["excludedTurn"] and repeated["accepted"] == 0
    assert repeated["observed"] == 3 and repeated["revision"] == 2
    assert QUOTE.encode() not in bound.db.read_bytes()


async def test_skipped_marker_cannot_hide_other_unchecked_source(bound):
    unknown, skipped, fresh = "3" * 32, "4" * 32, "5" * 32
    await run("observe", turnId=unknown, event="start")
    await run("pause")
    await run("observe", turnId=skipped, event="start")
    await run("resume")
    await run("observe", turnId=fresh, event="start")
    blocked = await run("submit", turn=4, turnId=fresh, document=material(4))
    assert blocked["accepted"] == 0 and blocked["unresolved"] == 2 and blocked["gaps"] == [2, 3]
    assert blocked["excludedEvents"] == 0 and blocked["pendingTurns"] == [4]
    await run("exclude", turn=3, turnId=skipped)
    assert (await run("retry"))["accepted"] == 0
    done = await run("unchanged", turn=2, turnId=unknown)
    assert done["accepted"] == 1 and done["confirmed"] == 4 and not done["unresolved"]


async def test_exclude_next_with_number_gap_keeps_hole_until_explicit_mapping(bound):
    skipped, fresh = "a" * 32, "b" * 32
    await run("exclude")
    await run("observe", turnId=skipped, event="start")
    await run("observe", turnId=fresh, event="start")
    pending = await run("submit", turn=3, turnId=fresh, document=material(3))
    assert pending["accepted"] == 0 and pending["gaps"] == [2] and pending["unresolved"] == 1
    assert pending["unassignedTurns"][0]["turnId"] == skipped and "exclusionHint" in pending
    linked = await run("exclude", turn=2, turnId=skipped)
    assert linked["excludedTurn"] and not linked["unresolved"] and not linked["gaps"]
    final = await run("retry")
    assert final["accepted"] == 1 and final["confirmed"] == 3


async def test_owner_exclude_reports_already_saved_after_missing_response(bound, monkeypatch):
    send = research._send

    def disconnect(packet):
        reply = send(packet)
        if packet["operation"] == "research.apply":
            raise ConnectionResetError
        return reply

    with monkeypatch.context() as m:
        m.setattr(research, "_send", disconnect)
        assert (await run("submit", turn=2, document=material(2)))["waitingReceipt"] == 1
    result = await asyncio.to_thread(sync_core.owner_control, bound.binding["id"], "exclude", 2)
    assert result["excludedTurn"] is False and result["replayed"] and result["recovered"] == 1
    assert result["confirmed"] == 2 and (await bound.service.detail(bound.stream))["revision"] == 2


async def test_owner_can_confirm_the_missing_number_without_guessing_anonymous_identity(bound):
    skipped, fresh = "7" * 32, "8" * 32
    sid = bound.binding["id"]
    await asyncio.to_thread(sync_core.owner_control, sid, "exclude")
    await run("observe", turnId=skipped, event="start")
    await run("observe", turnId=fresh, event="start")
    blocked = await run("submit", turn=3, turnId=fresh, document=material(3))
    assert blocked["pending"] == 1 and blocked["unresolved"] == 1 and blocked["gaps"] == [2]
    result = await asyncio.to_thread(sync_core.owner_control, sid, "exclude", 2)
    assert result["excludedTurn"] and not result["unresolved"] and not result["gaps"]
    confirmed = await asyncio.to_thread(sync_core.owner_control, sid, "retry")
    assert confirmed["accepted"] == 1 and confirmed["confirmed"] == 3
    assert not (await run("observe", turnId=skipped, event="start"))["eligible"]
