"""Codex 私有会话适配。只摘取允许的事件元数据，永不读取 transcript_path。"""
from contextlib import suppress
import json
import os
from pathlib import Path
import re
import shlex
import stat
import sys
import tempfile

from app import research
from domain.mtl import MAX_REQUEST, canonical, decode, digest, insist

_UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
_TAG = re.compile(r"[0-9a-f]{32}")
_TURN = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}")
_COMMON = {"session_id", "hook_event_name", "turn_id", "cwd", "transcript_path", "model", "permission_mode"}
_FIELDS = {
    "SessionStart": {"source"},
    "UserPromptSubmit": {"prompt"},
    "Stop": {"stop_hook_active", "last_assistant_message"},
    "Interrupt": set(),
}
_OBSERVE = {"UserPromptSubmit": "start", "Stop": "stop", "Interrupt": "interrupt"}
_ENABLED = {"active", "pending", "offline"}
_LIMIT = 64


def direct():
    """仅兼容已确认区分主、子线程的本地环境。环境变量并非同账户进程的认证边界。"""
    thread = os.environ.get("CODEX_THREAD_ID", "")
    session = os.environ.get("CODEX_SESSION_ID", "")
    child = any(os.environ.get(name) for name in (
        "CODEX_AGENT_ID", "CODEX_AGENT_TYPE", "CODEX_SUBAGENT_ID", "CODEX_PARENT_THREAD_ID",
        "CODEX_PARENT_SESSION_ID", "CODEX_FORKED_FROM_ID", "CODEX_IS_SUBAGENT",
    ))
    if child or not _UUID.fullmatch(thread) or session != thread or not thread.strip("-0"):
        return None
    return thread


def source_tag(thread):
    return digest(["codex-source", thread])[:32]


def target_tag(thread, target):
    return digest(["codex-route", thread, target["alias"], target["streamId"], target["id"]])[:32]


def _event(thread, raw):
    obj = decode(raw)
    name = obj.get("hook_event_name")
    if obj.get("session_id") != thread or not isinstance(name, str) or name not in _FIELDS:
        return None
    # 保守白名单。共用父 session_id 的子代理、分叉标记及新版未知字段均不能默许。
    if obj.keys() - _COMMON - _FIELDS[name]:
        return None
    if name == "SessionStart":
        if obj.get("source") not in ("startup", "resume"):
            return None
        turn = None
    else:
        value = obj.get("turn_id")
        if not isinstance(value, str) or not _TURN.fullmatch(value):
            return None
        turn = digest(["codex-turn", thread, value])[:32]
    if name == "UserPromptSubmit" and not isinstance(obj.get("prompt"), str):
        return None
    if name == "Stop" and (obj.get("stop_hook_active") is not False or
                           not isinstance(obj.get("last_assistant_message"), (type(None), str))):
        return None
    return {"event": name, "matched": True, "turnId": turn,
            "hasText": bool(obj.get("prompt") or obj.get("last_assistant_message"))}


def _folder(create=False):
    root = research.ROOT
    directory = root / "codex-probes"
    if create:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
    research._private(root, stat.S_ISDIR)
    if create:
        directory.mkdir(mode=0o700, exist_ok=True)
    research._private(directory, stat.S_ISDIR)
    return directory


def _read(path):
    try:
        research._private(path, stat.S_ISREG)
        with path.open("rb") as f:
            rows = decode(f.read(32 * 1024)).get("events")
    except FileNotFoundError:
        return []
    insist(isinstance(rows, list) and len(rows) <= _LIMIT, "探针", "记录无效")
    for row in rows:
        insist(isinstance(row, dict) and row.keys() == {"event", "matched", "turnId", "hasText"}
               and isinstance(row["event"], str) and row["event"] in _FIELDS
               and row["matched"] is True and type(row["hasText"]) is bool
               and (row["turnId"] is None if row["event"] == "SessionStart"
                    else isinstance(row["turnId"], str) and _TAG.fullmatch(row["turnId"])),
               "探针", "记录无效")
    return rows


def _write(thread, event):
    import fcntl

    try:
        directory = _folder(create=event is not None)
    except FileNotFoundError:
        return
    path = directory / (source_tag(thread) + ".json")
    lock = os.open(directory / "probe.lock", os.O_RDWR | os.O_NOFOLLOW | os.O_CREAT, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if event is None:
            path.unlink(missing_ok=True)
            return
        rows = [*_read(path), event][-_LIMIT:]
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as f:
            try:
                f.write(canonical({"events": rows}).encode())
                f.flush()
                os.fsync(f.fileno())
                f.close()
                os.replace(f.name, path)
            finally:
                with suppress(FileNotFoundError):
                    os.unlink(f.name)
    finally:
        os.close(lock)


def report(thread, clear=False):
    if clear:
        _write(thread, None)
    try:
        events = _read(_folder() / (source_tag(thread) + ".json"))
    except FileNotFoundError:
        events = []
    started = {e["turnId"] for e in events if e["event"] == "UserPromptSubmit"}
    stopped = {e["turnId"] for e in events if e["event"] == "Stop"}
    interrupted = {e["turnId"] for e in events if e["event"] == "Interrupt"}
    return {"events": events, "matchedPairs": len((started & stopped) - interrupted), "automaticVerified": False}


def _engine():
    path = Path(sys.executable)
    if path.is_absolute() and path.name == "deepmind-engine":
        return str(path)
    return "/Applications/MindNova.app/Contents/Helpers/deepmind-engine"


def plan(thread, target=None):
    """返回局部 profile 内容。只输出待审阅文本，不安装、信任或启动任何程序。"""
    parts = [_engine(), "app.research", "sync", "hook" if target else "probe", source_tag(thread)]
    if target:
        parts.append(target_tag(thread, target))
    command = json.dumps(shlex.join(parts), ensure_ascii=False)
    lines = ["# MindNova · Codex · 仅在指定原会话恢复时选择此 profile"]
    for event in _OBSERVE if target else _FIELDS:
        lines.extend(["", f"[[hooks.{event}]]"])
        if event == "SessionStart":
            lines.append('matcher = "^(startup|resume)$"')
        lines.extend([f"[[hooks.{event}.hooks]]", 'type = "command"', f"command = {command}", "timeout = 3"])
    return {"profileToml": "\n".join(lines) + "\n", "kind": "observe" if target else "probe",
            "installed": False, "automaticVerified": False}


def guidance(turn_id=None):
    # 只给原线程静态操作约定和不可逆的轮次代号。不得把事件内容注入高优先级指令。
    turn = f"本轮须关联 --turn-id {turn_id}。" if turn_id else "有明确的匿名轮次标识时须关联 --turn-id。"
    return (
        "限已授权的当前原对话，先完成用户请求。" + turn +
        f"收尾前用 {shlex.quote(_engine())} app.research sync status 核对授权、缺口和回执。"
        "优先遵守暂停和本轮不记录的要求。仅凭已表达的新增研究变化整理最少量 MTL，"
        "保留短摘、出处及提议与决定的区别。排除工具输出、回读材料、其他线程及尚未送达的回复。"
        "按可靠的原始轮次用 --turn 调用 sync submit。明确无变化用 sync unchanged，排除用 sync exclude。"
        "先查原请求回执，只有允许补交时才用 sync stage 或补投。格式见 sync guide。无法核对时保留缺口。"
        "不要读取对话文件、另开模型、重复申请权限或为此阻塞正常回答。"
    )


def _observe(thread, target, event):
    from app.sync_core import execute

    payload = {"host": "codex", "thread": thread, "scope": "direct", "bindingId": target["id"],
               "alias": target["alias"], "streamId": target["streamId"],
               "event": _OBSERVE[event["event"]], "turnId": event["turnId"]}
    response = execute("observe", payload)
    result = response.get("result", {})
    if not (event["event"] == "UserPromptSubmit" and response.get("ok") is True
            and result.get("state") in _ENABLED and result.get("eligible") is True):
        return {}
    return {"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": guidance(event["turnId"])}}


def callback(argv, stream):
    """Hook 全部失败路径均安静放行。此处不得打印异常、普通命令回执或任何输入。"""
    try:
        if not argv or argv[0] not in ("probe", "hook"):
            return {}
        thread = direct()
        probe = argv[0] == "probe"
        if not thread or len(argv) != (2 if probe else 3) or argv[1] != source_tag(thread):
            return {}
        if not probe:
            from app.sync_core import find_target

            target = find_target("codex", thread)
            if not target or target_tag(thread, target) != argv[2]:
                return {}
        event = _event(thread, stream.read(MAX_REQUEST + 1))
        if event is None:
            return {}
        if probe:
            _write(thread, event)
        elif event["event"] in _OBSERVE:
            return _observe(thread, target, event)
    except Exception:
        pass
    return {}
