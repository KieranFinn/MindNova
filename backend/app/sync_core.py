"""已授权的本机研究同步。没有模型、监听器或定时器，只响应当前受控调用。"""
from datetime import datetime
import os
import re
from uuid import uuid4

from app.sync_events import (PENDING, _drop, expired, pause, prune, record, settle_exclusions, suspended, view)
from app.sync_store import database
from app.sync_transport import (BLOCKED, TRANSIENT, advance, authorize, blocked, call, failed,
                                profile, reconcile, success)
from domain.mtl import Invalid, digest, fields, insist, integer, key

_CONTROL = {"pause", "resume", "exclude", "unbind", "flush", "retry"}
_ACTS = {
    "bind": ("consent", "recovery startTurn"),
    "observe": ("", "turn turnId sourceVersion event"),
    "exclude": ("", "turn turnId sourceVersion"),
    "unchanged": ("turn", "sourceVersion turnId"),
    "submit": ("turn document", "sourceVersion turnId"),
    "stage": ("turn document", "sourceVersion turnId"),
}
_AUTH_ERRORS = {"denied", "unauthorized", "unbound"}


def _source(host, thread):
    return digest(["sync", os.getuid(), key(host, "host"), key(thread, "thread")])


def _validate(action, payload):
    insist(isinstance(action, str) and action in _CONTROL | _ACTS.keys() | {"status"}, "同步", "未知操作")
    required, optional = _ACTS.get(action, ("", ""))
    fields(payload, "host thread alias streamId scope " + required, optional="bindingId " + optional)
    insist(payload["scope"] == "direct", "来源", "仅限已明确授权的原始线程", "denied")
    insist(re.fullmatch("[a-z][a-z0-9-]{1,31}", key(payload["alias"], "alias")), "连接", "别名格式无效")
    key(payload["streamId"], "streamId")
    return _source(payload["host"], payload["thread"])


def _bind(store, payload, source):
    recovery = payload.get("recovery", False)
    insist(payload["consent"] is True and type(recovery) is bool, "来源", "需要用户明确同意范围", "denied")
    existing = store.find(alias=payload["alias"])
    if existing:
        _match(existing, payload, source)
        insist(existing["recovery"] == recovery and payload.get("startTurn", existing["startTurn"])
               == existing["startTurn"], "绑定", "请先核对已选范围，不能覆盖原绑定", "conflict")
        profile(existing)
        return view(existing)
    insist(not store.find(source=source) and "bindingId" not in payload, "绑定", "该来源已有绑定", "conflict")
    state = dict(id=str(uuid4()), alias=payload["alias"], streamId=payload["streamId"], host=payload["host"],
                 source=source, recovery=recovery, turns={}, unassigned=[], confirmed=0, paused=False,
                 connectionPaused=False, excludeNext=False, lastReceipt=None, lastSuccess=None, lastAccepted=0,
                 lastDelayMs=None, lastRequest=None, resumedAt=None, fence=0, boundary=False)
    success(state)
    info = authorize(state)
    last = info.pop("lastTurn")
    start = integer(payload.get("startTurn", last), "startTurn", last)
    state.update(**info, startTurn=start, observed=start)
    store.save(state)
    return view(state)


def _match(state, data, source):
    insist(state and state["source"] == source and state["streamId"] == data["streamId"]
           and data.get("bindingId", state["id"]) == state["id"], "来源", "当前线程尚未绑定", "unbound")


def find_target(host: str, thread: str, *, inactive=False) -> dict:
    """只查一个当前用户、宿主和线程的匿名指纹。凭据还会在每次交付前核验。"""
    with database() as store:
        state = store.find(source=_source(host, thread))
        if state and (inactive or (not expired(state) and state["error"] not in _AUTH_ERRORS)):
            return {k: state[k] for k in ("id", "alias", "streamId")}
    return {}


def _check(store, state):
    if prune(state):
        store.save(state)
    insist(not expired(state), "连接", "本次授权已经到期", "denied")
    try:
        profile(state)
    except Invalid as exc:
        failed(state, exc.code)
        store.save(state)
        raise


def _transfer(state, operation, *args, **kwargs):
    # 只有已进入正式接入路径的错误才形成重试状态，输入校验错误不影响原队列。
    try:
        return operation(*args, **kwargs)
    except Invalid as exc:
        if exc.code not in TRANSIENT | BLOCKED:
            raise
        failed(state, exc.code)
        return 0


def _activity(store, state, action, data, stats):
    if action in ("pause", "resume"):
        pause(state, "paused", action == "pause")
        store.save(state)
        if action == "pause" and state["error"] not in _AUTH_ERRORS:
            stats["recovered"] += _transfer(state, reconcile, store, state)
        return
    insist(state["error"] not in _AUTH_ERRORS or action == "exclude", "同步", "请重新核对授权", "denied")
    if action in ("flush", "retry"):
        insist(not suspended(state), "同步", "同步已暂停", "paused")
        _transfer(state, advance, store, state, stats, flush=action == "flush", force=True)
        return
    if suspended(state) and action != "exclude":
        # 暂停时不接触正文；只封住数字轮次或匿名事件本身，防止恢复时回填。
        record(state, "observe", data)
        stats["eligible"] = False
        return
    if action in ("stage", "submit", "unchanged") and not blocked(state):
        stats["recovered"] += _transfer(state, reconcile, store, state)
        if state["error"] in _AUTH_ERRORS:
            return
    turn, row = record(state, action, data)
    if not suspended(state):
        settle_exclusions(state)
    if action == "observe":
        stats["eligible"] = (row["kind"] == "seen" and row.get("event") == "start"
                             and not row.get("guided") and state["error"] not in BLOCKED)
        if stats["eligible"]:
            row["guided"] = True
    if action == "exclude":
        store.save(state)
        if not suspended(state) and state["error"] not in _AUTH_ERRORS:
            stats["recovered"] += _transfer(state, reconcile, store, state)
    if row and row["kind"] == "skip":
        stats["excludedTurn"] = True
        return
    if row and row["kind"] == "saved":
        stats.update(replayed=True, originalAccepted=row["count"])
        if action == "exclude":
            stats["excludedTurn"] = False
        return
    if action not in ("stage", "submit", "unchanged"):
        return
    doc = data.get("document")
    if doc and not blocked(state):
        # 断线时只允许按原授权保存待交增量。拒绝、过期、撤销会丢弃待交正文。
        _transfer(state, call, state, "capabilities.describe")
        if state["error"] in _AUTH_ERRORS:
            return
    store.save(state, turn, doc)
    if action in ("unchanged", "submit"):
        _transfer(state, advance, store, state, stats, ephemeral=doc if not state["recovery"] else None)


def _run(store, state, action, data, *, external):
    if action == "unbind":
        store.erase(state)
        return {**view(state), "state": "unbound", "pending": 0, "staged": 0, "pendingTurns": []}
    if prune(state):
        store.save(state)
    if action == "status":
        return view(state, external=external)
    if action != "pause":
        _check(store, state)
    stats = {"accepted": 0, "recovered": 0}
    _activity(store, state, action, data, stats)
    current = state["turns"].get(str(data.get("turn")))
    if current and current["kind"] == "saved" and action in ("submit", "stage"):
        # 重放较早的轮次时，同时返回该轮回执和最新位置，二者不能混用。
        stats.update(receipt=current["receipt"], requestId=current["requestId"])
    if not state["recovery"]:
        for row in state["turns"].values():
            if row["kind"] in PENDING and not row.get("sent"):
                _drop(row, "seen")
    store.save(state)
    return {**view(state, external=external), **stats}


def execute(action: str, payload: dict) -> dict:
    """CLI 使用的单请求入口。返回状态不包含配对凭据、预览票据、来源原话或模型输入。"""
    try:
        source = _validate(action, payload)
        with database(write=True, create=action == "bind") as store:
            if action == "bind":
                result = _bind(store, payload, source)
            else:
                state = store.find(alias=payload["alias"])
                _match(state, payload, source)
                result = _run(store, state, action, payload, external=True)
            return {"ok": True, "result": result}
    except Invalid as exc:
        return {"ok": False, "code": exc.code, "message": str(exc)}
    except (ValueError, OSError, TypeError, KeyError, OverflowError, AttributeError):
        return {"ok": False, "code": "unavailable", "message": "请核对本机连接、授权与待办格式。"}


def owner_list() -> list[dict]:
    with database() as store:
        states = store.all()
    if any(prune(s) for s in states):
        with database(write=True) as store:
            states = store.all()
            for state in states:
                if prune(state):
                    store.save(state)
    return [view(state) for state in states]


def owner_control(binding_id: str, action: str, turn: int | None = None) -> dict:
    insist(action in _CONTROL and (action == "exclude" or turn is None), "同步", "操作或轮次无效")
    with database(write=True) as store:
        state = store.find(binding=key(binding_id, "绑定"))
        insist(state, "绑定", "本机绑定不可用", "unbound")
        return _run(store, state, action, {"turn": turn} if turn is not None else {}, external=False)


def owner_connection(alias: str, action: str, expires_at: str | None) -> None:
    """宿主连接生命周期变化。处理连接暂停时，独立保留用户本人的同步暂停选择。"""
    insist(action in ("pause", "resume", "revoke"), "连接", "操作无效")
    with database(write=True) as store:
        state = store.find(alias=key(alias, "alias"))
        if not state or (expires_at and datetime.fromisoformat(state["expiresAt"]) != datetime.fromisoformat(expires_at)):
            return
        if action == "revoke":
            store.erase(state)
            return
        pause(state, "connectionPaused", action == "pause")
        prune(state)
        store.save(state)
