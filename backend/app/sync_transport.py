"""只调用已配对的研究接口。写前落盘，同一请求的结果未确定时先查回执。"""
from datetime import datetime, timezone
import stat
import time

from app import research
from app.sync_events import PENDING, _drop, expired, prune, suspended
from domain.mtl import Invalid, decode, digest, insist, integer, key, word

BLOCKED = {"unauthorized", "denied", "unbound", "conflict", "invalid", "stale"}
TRANSIENT = {"offline", "unknown", "timeout", "unavailable", "busy"}
_LIMIT = 5


def profile(state):
    alias = state["alias"]
    path = research.CLIENTS / (alias + ".json")
    try:
        research._private(research.ROOT, stat.S_ISDIR)
        research._private(research.CLIENTS, stat.S_ISDIR)
        research._private(path, stat.S_ISREG)
        with path.open("rb") as f:
            info = decode(f.read(4096))
        token = word(info.get("token"), "连接", 128)
        pin = digest(["queue", state["id"], token])
        insist(info.get("alias") == alias and len(token) >= 32 and state.get("pin", pin) == pin,
               "连接", "配对已改变，请重新授权", "denied")
        return token
    except (OSError, Invalid):
        raise Invalid("连接", "请检查本机配对与凭据权限", "denied") from None


def call(state, operation, **data):
    if "expiresAt" in state:
        insist(not expired(state), "连接", "授权已到期", "denied")
    token = profile(state)
    try:
        packet = {"operation": operation, "alias": state["alias"], "token": token, "input": data}
        response = research._send(packet)
        if not response["ok"]:
            code = response.get("code")
            raise Invalid("接入", "请核对本机连接和待办", code if code in BLOCKED | TRANSIENT else "unknown")
        return response["result"]
    except Invalid:
        raise
    except (OSError, ValueError, KeyError, TypeError):
        raise Invalid("接入", "应用未连接或未收到完整响应", "offline") from None


def head(state):
    result = call(state, "research.changes", headOnly=True)
    tip = result["continuation"]
    insist(result["more"] is False and tip["header"]["streamId"] == state["streamId"],
           "连接", "授权与所选研究脉络不符", "denied")
    return {"head": key(tip["previous"], "previous"), "revision": integer(result["revision"], "revision", 1),
            "cursor": integer(result["cursor"], "cursor", 1), "lastTurn": integer(tip["lastTurn"], "lastTurn", 1)}


def authorize(state):
    state["pin"] = digest(["queue", state["id"], profile(state)])
    result = call(state, "capabilities.describe")
    info = result["connection"]
    insist(result.get("localOnly") is True and info["alias"] == state["alias"]
           and {"read", "append"} <= set(info["permissions"]), "连接", "需要当前脉络的本机读写许可", "denied")
    until = datetime.fromisoformat(info["expiresAt"])
    insist(until.tzinfo and until.timestamp() > time.time(), "连接", "授权已到期", "denied")
    state["expiresAt"] = until.astimezone(timezone.utc).isoformat()
    return head(state)


def failed(state, code):
    state["error"] = code
    if code in {"unauthorized", "denied", "unbound"}:
        prune(state, denied=True)
    if code in TRANSIENT:
        state["attempts"] += 1
        delay = 60 if code == "busy" else min(300, 5 * (2 ** min(6, state["attempts"] - 1)))
        state["retryAt"] = int(time.time()) + delay


def success(state):
    state.update(error=None, retryAt=0, attempts=0)


def blocked(state):
    return state["error"] in BLOCKED or state["attempts"] >= _LIMIT or state["retryAt"] > time.time()


def _confirm(store, state, turn, row, result):
    # 回执必须描述本次待交的同一批材料，不能仅凭请求标识推进位置。
    count = result.get("originalAccepted", result.get("accepted"))
    insist(result["requestId"] == row["requestId"] and result["head"] == row["batchId"]
           and result["status"] == "saved" and result["revision"] == row["base"] + 1
           and count == row["count"] and result["skipped"] == 0 and result["total"] == state["cursor"] + count,
           "回执", "返回的批次、数量或前序不符", "conflict")
    receipt = key(result["receipt"], "receipt")
    applied = word(result["appliedAt"], "appliedAt", 48)
    state.update(revision=result["revision"], cursor=result["total"], head=result["head"], confirmed=turn,
                 lastReceipt=receipt, lastSuccess=applied, lastAccepted=count, lastRequest=row["requestId"],
                 lastDelayMs=max(0, int(datetime.fromisoformat(applied).timestamp() * 1000)
                                 - row.get("atMs", row["at"] * 1000)))
    row.update(kind="saved", sent=False, body=False, receipt=receipt)
    success(state)
    store.save(state)


def reconcile(store, state):
    if state["connectionPaused"] or expired(state):
        return 0
    for n, row in state["turns"].items():
        if not row.get("sent"):
            continue
        result = call(state, "research.receipt", requestId=row["requestId"], allowMissing=True)
        if result.get("status") != "missing":
            _confirm(store, state, int(n), row, result)
            return row["count"]
        insist(result["requestId"] == row["requestId"], "回执", "回执不一致", "conflict")
        row["sent"] = False
        if row["kind"] not in PENDING:
            _drop(row, row["kind"])
        store.save(state)
    return 0


def _deliver(store, state, turn, row, doc):
    insist(doc is not None and digest(doc) == row["signature"], "待办", "请重新提供原始判定", "stale")
    tip = head(state)
    insist(all(state[k] == tip[k] for k in ("revision", "cursor", "head")) and
           row["previous"] == tip["head"] and tip["lastTurn"] < turn,
           "待办", "前序已改变，请核对双方增量", "conflict")
    base = state["revision"]
    diff = call(state, "research.preview", document=doc, base=base)
    expected = [{"batchId": row["batchId"], "added": row["count"], "skipped": 0}]
    insist(diff["base"] == base and diff["status"] == "ready" and diff["added"] == row["count"]
           and diff["links"] == row["links"] and diff["skipped"] == 0 and diff["changes"] == expected,
           "预览", "新增量或前序不符", "conflict")
    row.update(sent=True, base=base)
    store.save(state)
    result = call(state, "research.apply", document=doc, base=base, preview=diff["preview"],
                  requestId=row["requestId"])
    _confirm(store, state, turn, row, result)
    return result["accepted"]


def advance(store, state, stats, *, flush=False, force=False, ephemeral=None):
    if suspended(state) or expired(state) or (not force and blocked(state)):
        return
    stats["recovered"] += reconcile(store, state)
    if state["unassigned"]:
        return
    if flush:
        for row in state["turns"].values():
            if row["kind"] == "staged":
                row["kind"] = "ready"
        store.save(state)
    target = max((int(n) for n, r in state["turns"].items() if r["kind"] == "ready"), default=0)
    if not target:
        if force:
            tip = head(state)
            insist(all(state[k] == tip[k] for k in ("revision", "head", "cursor")),
                   "待办", "请核对其他接入者的变化", "conflict")
            success(state)
        return
    delivered = 0
    for turn in range(state["startTurn"] + 1, target + 1):
        row = state["turns"].get(str(turn))
        if not row or row["kind"] == "seen":
            break
        if row["kind"] not in PENDING:
            continue
        if not row.get("body") and not ephemeral:
            _drop(row, "seen")
            break
        doc = store.document(state, turn) if row.get("body") else ephemeral
        stats["accepted"] += _deliver(store, state, turn, row, doc)
        delivered += 1
        if delivered >= 8:
            break
