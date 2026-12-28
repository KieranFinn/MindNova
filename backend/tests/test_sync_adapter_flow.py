"""从 app.research 到实际本地队列。用合成授权接口替换套接字，无真实资料或模型。"""
import io
import json
import os
import shlex
import sys
import tomllib

import pytest

from app import research, sync_probe
from domain.mtl import canonical

THREAD = "159cf64f-2781-41ce-81eb-2afbeae45c0b"
OTHER = "5651aa50-5aec-4f4f-b41d-bdc2ce646ae0"
ALIAS = "garden"
STREAM = "mint-window"
PRIVATE = "NEVER_IN_LOGS"
TOKEN = "synthetic-profile-for-queue-tests-only"
HOST = {"session_id": THREAD, "cwd": "/same", "transcript_path": "/ignored", "model": "fake"}
PROMPT = {**HOST, "hook_event_name": "UserPromptSubmit", "prompt": PRIVATE, "turn_id": "source-a"}
STOP = {**HOST, "hook_event_name": "Stop", "stop_hook_active": False, "last_assistant_message": PRIVATE,
        "turn_id": "source-a"}


def document():
    change = {"id": "draw", "kind": "idea", "topic": "light", "title": "画出遮蔽时间",
              "source": {"turn": 2, "role": "user", "turnStartedAt": "2026-01-05T05:00:00Z",
                         "excerpt": PRIVATE}, "links": [], "summary": "观察叶缘影子。"}
    return {"format": "mindnova-mtl", "version": "0.1", "streamId": STREAM,
            "title": "薄荷", "mode": "incremental", "sourceType": "external-dialogue",
            "visibility": "private", "language": "zh-CN", "topics": {"light": "日照"},
            "batches": [{"batchId": "line", "previous": "root", "title": "影子", "changes": [change]}]}


@pytest.fixture
def local(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CODEX_THREAD_ID", THREAD)
    monkeypatch.setenv("CODEX_SESSION_ID", THREAD)
    for name in ("CODEX_AGENT_ID", "CODEX_AGENT_TYPE", "CODEX_SUBAGENT_ID", "CODEX_PARENT_THREAD_ID",
                 "CODEX_PARENT_SESSION_ID", "CODEX_FORKED_FROM_ID", "CODEX_IS_SUBAGENT"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(research, "ROOT", tmp_path / "research")
    monkeypatch.setattr(research, "CLIENTS", research.ROOT / "clients")
    research.ROOT.mkdir(mode=0o700)
    research.CLIENTS.mkdir(mode=0o700)
    path = research.CLIENTS / f"{ALIAS}.json"
    path.write_text(canonical({"alias": ALIAS, "token": TOKEN}))
    path.chmod(0o600)
    calls = []

    def send(packet):
        assert packet["token"] == TOKEN and packet["alias"] == ALIAS
        op, data = packet["operation"], packet["input"]
        calls.append(op)
        if op == "capabilities.describe":
            result = {"localOnly": True, "connection": {"permissions": ["read", "append"], "alias": ALIAS,
                                                        "expiresAt": "2099-02-01T00:00:00Z"}}
        elif op == "research.changes":
            assert data == {"headOnly": True}
            result = {"more": False, "revision": 1, "cursor": 3, "continuation": {
                "header": {"streamId": STREAM}, "previous": "root", "lastTurn": 1}}
        elif op == "research.preview":
            assert data == {"base": 1, "document": document()}
            result = {"base": 1, "status": "ready", "preview": "preview-temporary-only",
                      "added": 1, "skipped": 0, "links": 0,
                      "changes": [{"batchId": "line", "added": 1, "skipped": 0}]}
        elif op == "research.apply":
            assert data["preview"] == "preview-temporary-only" and data["document"] == document()
            result = {"requestId": data["requestId"], "status": "saved", "revision": 2, "head": "line",
                      "accepted": 1, "skipped": 0, "total": 4, "receipt": "test-receipt",
                      "appliedAt": "2026-01-05T06:00:00Z"}
        else:
            raise AssertionError(op)
        return {"ok": True, "result": result}

    monkeypatch.setattr(research, "_send", send)

    def command(*argv, data=None, failure=None):
        monkeypatch.setattr(sys, "argv", ["app.research", *argv])
        monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(canonical(data or {}).encode())))
        mask = os.umask(0o077)
        try:
            result = research.main()
        finally:
            os.umask(mask)
        output = capsys.readouterr()
        assert not output.err and all(k not in output.out for k in (PRIVATE, THREAD, TOKEN, "preview-temporary-only"))
        parsed = json.loads(output.out)
        if failure:
            assert result == 1 and parsed["ok"] is False and parsed["code"] == failure
            return parsed
        assert result == 0, parsed
        return parsed.get("result", parsed)

    def sync(*args, **kwargs):
        return command("sync", *args, **kwargs)

    sync.app = command
    sync.calls = calls
    return sync


def _bind(sync, *flags):
    return sync("bind", ALIAS, "--stream", STREAM, "--consent", *flags)


def _enable(sync):
    _bind(sync, "--recovery")
    tag = sync("identity")["sourceTag"]
    for event in (PROMPT, STOP):
        assert sync("probe", tag, data=event) == {}
    plan = sync("plan", "--observe")
    assert ALIAS not in plan["profileToml"] and STREAM not in plan["profileToml"]
    group = tomllib.loads(plan["profileToml"])["hooks"]
    assert group.keys() == {"UserPromptSubmit", "Stop", "Interrupt"}
    return shlex.split(group["Stop"][0]["hooks"][0]["command"])[3:]


def test_review_attach_and_commit_once(local):
    hook = _enable(local)
    local.calls.clear()
    answer = local(*hook, data=PROMPT)["hookSpecificOutput"]
    status = local("status")
    token = status["unassignedTurns"][0]["turnId"]
    assert token in answer["additionalContext"] and answer["hookEventName"] == "UserPromptSubmit"
    assert status["unresolved"] == 1 and status["observed"] == status["checked"] == 1
    assert not local.calls
    sent = local("submit", "--turn", "2", "--turn-id", token, "--input", "-", data={"document": document()})
    assert sent["accepted"] == 1 and sent["lastReceipt"] == "test-receipt"
    assert sent["confirmed"] == 2 and sent["cursor"] == 4 and not sent["unresolved"]
    for event in (STOP, STOP, PROMPT):
        assert local(*hook, data=event) == {}
    assert local("status")["confirmed"] == 2 and local.calls.count("research.apply") == 1
    same = local("submit", "--turn", "2", "--turn-id", token, "--input", "-", data={"document": document()})
    assert not same["accepted"] and local.calls.count("research.apply") == 1
    assert not any(PRIVATE.encode() in p.read_bytes() for p in research.ROOT.rglob("*") if p.is_file())


def test_no_change_interrupt_and_exclusion(local):
    hook = _enable(local)
    local.calls.clear()
    assert local(*hook, data=STOP) == {}
    assert local(*hook, data=STOP) == {}
    token = local("status")["unassignedTurns"][0]["turnId"]
    result = local("unchanged", "--turn", "2", "--turn-id", token)
    assert result["checked"] == 2 and result["cursor"] == 3 and not result["lastReceipt"]
    local("exclude")
    assert local(*hook, data={**PROMPT, "turn_id": "one-skip"}) == {}
    local("pause")
    assert local(*hook, data={**PROMPT, "turn_id": "during-pause"}) == {}
    local("resume")
    previous = local("status")["unassignedTurns"]
    assert len(previous) == 2 and all(item["excluded"] for item in previous)
    for n, row in enumerate(previous, 3):
        local("exclude", "--turn", str(n), "--turn-id", row["turnId"])
    assert local(*hook, data={**HOST, "turn_id": "interrupt", "hook_event_name": "Interrupt"}) == {}
    assert local(*hook, data={**PROMPT, "turn_id": "interrupt"}) == {}
    result = local("status")
    assert result["excluded"] == 2 and result["unassignedTurns"][0]["event"] == "interrupt"
    assert not local.calls


def test_wrong_source_no_reads_or_output(local, monkeypatch):
    hook = _enable(local)
    local.calls.clear()
    for message in ({**PROMPT, "session_id": OTHER}, {**PROMPT, "agent_id": "subagent"}):
        assert local(*hook, data=message) == {}
    local("submit", "--turn", "2", "--input", "-", data={"scope": "direct", "thread": OTHER}, failure="invalid")
    local("submit", "--turn", "2", "--input", "-", data={"host": "codex", "document": document()}, failure="invalid")
    local("submit", "wrong", "--stream", STREAM, "--file", "/does/not/exist", failure="denied")
    with monkeypatch.context() as m:
        m.setenv("CODEX_THREAD_ID", OTHER)
        assert local(*hook, data=PROMPT) == {}
        local("status", failure="denied")
        m.setenv("CODEX_SESSION_ID", OTHER)
        assert local(*hook, data={**PROMPT, "session_id": OTHER}) == {}
        local("status", ALIAS, "--stream", STREAM, failure="unbound")
    assert not local("status")["unresolved"] and not local.calls


def test_renewed_binding_cannot_reuse_old_profile(local):
    old = _enable(local)
    assert local("unbind")["state"] == "unbound"
    _bind(local, "--recovery")
    assert local(*old, data=PROMPT) == {}
    assert not local("status")["unresolved"]
    local.app("forget", ALIAS)
    assert not (research.CLIENTS / f"{ALIAS}.json").exists()
    local("status", failure="unbound")


def test_no_binding_or_recovery_by_default(local):
    local("bind", ALIAS, "--stream", STREAM, failure="invalid")
    local("bind", ALIAS, "--stream", STREAM, "--cons", failure="invalid")
    local("status", failure="unbound")
    assert not _bind(local)["recovery"]
    local("stage", "--turn", "2", "--input", "-", data={"document": document()}, failure="denied")
    assert not local("status")["pending"]


def test_assistant_guide_is_static_and_scoped_to_authorized_source(local):
    local("guide", failure="unbound")
    bound = _bind(local)
    assert bound["threadTag"] == local("identity")["threadTag"]
    local.calls.clear()
    guide = local("guide")
    assert guide["mode"] == "on_demand" and not guide["recovery"] and "sync submit" in guide["instructions"]
    assert "proposal" in guide["kinds"] and "adopts" in guide["relations"]
    assert ALIAS not in canonical(guide) and STREAM not in canonical(guide)
    local("pause")
    local("guide", failure="denied")
    local("submit", "--turn", "2", "--file", "/does/not/exist", failure="denied")
    assert not local.calls
