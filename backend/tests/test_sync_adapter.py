"""使用合成的宿主标识、私有临时目录和离线进程验证 Codex 探针。"""
import io
import json
from pathlib import Path
import shlex
import subprocess
import sys
import tomllib

import pytest

from app import research, sync_probe
from domain.mtl import MAX_REQUEST, canonical

THREAD = "9f4fee25-b975-4a8d-9ca0-d35d77ce416f"
OTHER = "54135de9-87c8-4004-a1f5-766a854980a2"
TAG = sync_probe.source_tag(THREAD)
SECRET = "DO_NOT_PERSIST_ANYWHERE"
SUBMIT = {"session_id": THREAD, "turn_id": "test-turn-37", "hook_event_name": "UserPromptSubmit",
          "cwd": "/same", "transcript_path": f"/{SECRET}/ignored.jsonl", "model": "stub", "prompt": SECRET}
STOP = {"session_id": THREAD, "turn_id": "test-turn-37", "hook_event_name": "Stop",
        "stop_hook_active": False, "last_assistant_message": None}
INTERRUPT = {"session_id": THREAD, "turn_id": "interrupted", "hook_event_name": "Interrupt",
             "permission_mode": "default"}
RESUME = {"session_id": THREAD, "hook_event_name": "SessionStart", "source": "resume"}


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(research, "ROOT", tmp_path / "research")
    monkeypatch.setattr(research, "CLIENTS", research.ROOT / "clients")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CODEX_SESSION_ID", THREAD)
    monkeypatch.setenv("CODEX_THREAD_ID", THREAD)
    for name in ("CODEX_AGENT_ID", "CODEX_AGENT_TYPE", "CODEX_SUBAGENT_ID", "CODEX_PARENT_THREAD_ID",
                 "CODEX_PARENT_SESSION_ID", "CODEX_FORKED_FROM_ID", "CODEX_IS_SUBAGENT"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path


def invoke(home, *argv, event=None, changes=None):
    env = {"HOME": str(home), "CODEX_THREAD_ID": THREAD, "CODEX_SESSION_ID": THREAD, **(changes or {})}
    p = subprocess.run([sys.executable, "-B", "-m", "app.research", "sync", *argv],
                       cwd=Path(__file__).parents[1], env=env, input=canonical(event or {}).encode(),
                       capture_output=True, timeout=10)
    assert not p.stderr and SECRET.encode() not in p.stdout
    return p.returncode, json.loads(p.stdout)


def test_formal_command_review_plan_and_events(tmp_path):
    assert invoke(tmp_path, "identity")[1]["result"]["direct"] is True
    result = invoke(tmp_path, "plan")[1]["result"]
    assert result["installed"] is False and not result["automaticVerified"]
    assert THREAD not in result["profileToml"]
    hooks = tomllib.loads(result["profileToml"])["hooks"]
    assert hooks.keys() == {"SessionStart", "UserPromptSubmit", "Stop", "Interrupt"}
    for name, definitions in hooks.items():
        group, = definitions
        if name != "SessionStart":
            assert "matcher" not in group
        handler, = group["hooks"]
        command = shlex.split(handler["command"])
        assert command[1:] == ["app.research", "sync", "probe", TAG]
        assert Path(command[0]).is_absolute() and handler["timeout"] <= 3
    assert invoke(tmp_path, "plan", "--observe")[1]["code"] == "unverified"
    assert not list(tmp_path.iterdir())
    for event in (RESUME, INTERRUPT, SUBMIT, STOP):
        assert invoke(tmp_path, "probe", TAG, event=event) == (0, {})
    info = invoke(tmp_path, "probe-report")[1]["result"]
    assert info["matchedPairs"] == 1 and not info["automaticVerified"]
    assert [e["event"] for e in info["events"]] == ["SessionStart", "Interrupt", "UserPromptSubmit", "Stop"]
    assert [e["hasText"] for e in info["events"]] == [False, False, True, False]
    assert info["events"][2]["turnId"] == info["events"][3]["turnId"]
    assert len({e["turnId"] for e in info["events"]}) == 3
    for f in tmp_path.rglob("*"):
        assert f.stat().st_mode & 0o077 == 0
        if f.is_file():
            assert all(value not in f.read_text() for value in (SECRET, THREAD, "test-turn-37", "/same"))
    assert invoke(tmp_path, "probe-clear")[1]["result"]["events"] == []


def test_missing_or_ambiguous_host_refuses_both_interfaces(tmp_path):
    for env in ({"CODEX_THREAD_ID": OTHER}, {"CODEX_SESSION_ID": ""}, {"CODEX_AGENT_ID": "child"},
                {"CODEX_PARENT_THREAD_ID": OTHER}, {"CODEX_THREAD_ID": "x", "CODEX_SESSION_ID": "x"}):
        assert not invoke(tmp_path, "identity", changes=env)[1]["result"]["direct"]
        assert invoke(tmp_path, "status", changes=env)[1]["code"] == "denied"
        assert invoke(tmp_path, "probe", TAG, event=SUBMIT, changes=env) == (0, {})
    both = {"CODEX_THREAD_ID": OTHER, "CODEX_SESSION_ID": OTHER}
    assert invoke(tmp_path, "probe", TAG, event={**SUBMIT, "session_id": OTHER}, changes=both) == (0, {})
    assert not list(tmp_path.iterdir())


def test_thread_number_requires_explicit_local_display(tmp_path):
    plain = invoke(tmp_path, "identity")[1]["result"]
    assert THREAD not in canonical(plain)
    assert invoke(tmp_path, "identity", "--show-thread")[1]["result"]["thread"] == THREAD
    child = {"CODEX_THREAD_ID": OTHER}
    assert invoke(tmp_path, "identity", "--show-thread", changes=child)[1]["code"] == "denied"
    assert not list(tmp_path.iterdir())


def test_interrupted_turn_is_not_a_complete_probe_pair(isolated):
    for event in (SUBMIT, STOP, {**INTERRUPT, "turn_id": SUBMIT["turn_id"]}):
        sync_probe.callback(["probe", TAG], io.BytesIO(canonical(event).encode()))
    assert sync_probe.report(THREAD)["matchedPairs"] == 0


@pytest.mark.parametrize("data", [
    {**SUBMIT, "session_id": OTHER}, {**SUBMIT, "turn_id": ""}, {**SUBMIT, "agent_id": "child"},
    {**SUBMIT, "parent_thread_id": THREAD}, {**SUBMIT, "source": "fork"}, {**SUBMIT, "prompt": 3},
    {**RESUME, "source": "fork"}, {**STOP, "stop_hook_active": True}, {**STOP, "agent_type": "subagent"},
    {**STOP, "hook_event_name": "SubagentStop"}, {**STOP, "unexpected": "unknown"},
    {**STOP, "hook_event_name": "PostToolUse"}, {**STOP, "hook_event_name": []},
    {"thread": THREAD, "scope": "direct"}, {},
])
def test_foreign_and_unsupported_events_leave_no_trace(isolated, data):
    assert sync_probe.callback(["probe", TAG], io.BytesIO(canonical(data).encode())) == {}
    assert not list(isolated.iterdir())


def test_invalid_payloads_and_missing_turn_do_not_fail_chat(isolated):
    for raw in (b"{", b'{"session_id":"x","session_id":"y"}', b'"' + b"x" * MAX_REQUEST + b'"', b"\xff"):
        assert sync_probe.callback(["probe", TAG], io.BytesIO(raw)) == {}
    assert not list(isolated.iterdir())
    source = io.BytesIO(canonical(SUBMIT).encode())
    assert sync_probe.callback(["probe", "bad"], source) == {}
    assert source.tell() == 0


def test_report_bound_and_private(isolated):
    for i in range(68):
        source = io.BytesIO(canonical({**STOP, "turn_id": f"item-{i}"}).encode())
        assert sync_probe.callback(["probe", TAG], source) == {}
    assert len(sync_probe.report(THREAD)["events"]) == 64
    path, = research.ROOT.rglob("*.json")
    before = path.read_bytes()
    path.chmod(0o644)
    assert sync_probe.callback(["probe", TAG], io.BytesIO(canonical(SUBMIT).encode())) == {}
    assert path.read_bytes() == before


def test_callbacks_do_not_follow_symlinks(isolated):
    sink = isolated / "private"
    sink.mkdir(mode=0o700)
    research.ROOT.symlink_to(sink)
    assert sync_probe.callback(["probe", TAG], io.BytesIO(canonical(SUBMIT).encode())) == {}
    assert not list(sink.iterdir())
