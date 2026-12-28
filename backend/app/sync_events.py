"""单线程来源账本。宿主信号不能代替助手的语义判定，未核对的旧轮次会阻止后来者越过。"""
from datetime import datetime, timezone
import re
import time

from app.sync_store import RETENTION
from domain.mtl import KINDS, RELATIONS, _source, digest, fields, header, insist, integer, key, word

EVENTS = {"start": 1, "stop": 2, "interrupt": 3}
PENDING = {"ready", "staged"}


def utc_stamp():
    return datetime.now(timezone.utc).isoformat()


def suspended(state):
    return state["paused"] or state["connectionPaused"]


def expired(state):
    return datetime.fromisoformat(state["expiresAt"]).timestamp() <= time.time()


def _positions(state):
    rows = state["turns"]
    gaps = [n for n in range(state["startTurn"] + 1, state["observed"] + 1)
            if rows.get(str(n), {}).get("kind", "seen") == "seen"]
    return gaps, gaps[0] - 1 if gaps else state["observed"]


def view(state, *, external=False):
    gaps, checked = _positions(state)
    rows = list(state["turns"].values())
    pending = sum(r["kind"] in PENDING or bool(r.get("sent")) for r in rows)
    error = state["error"]
    status = ("expired" if expired(state) else "paused" if suspended(state) else
              "denied" if error in ("denied", "unauthorized", "unbound") else
              "conflict" if error in ("conflict", "invalid", "stale") else
              "offline" if error else "pending" if pending else "active")
    result = {k: state[k] for k in (
        "id", "alias", "streamId", "host", "observed", "confirmed", "revision", "cursor", "head",
        "lastReceipt", "lastAccepted", "lastSuccess", "expiresAt", "recovery", "error", "excludeNext",
        "paused", "connectionPaused", "startTurn", "lastRequest", "retryAt", "attempts", "lastDelayMs",
    )}
    result.update(state=status, threadTag=state["source"][:12], mode="on_demand", checked=checked,
                  gaps=gaps[:64], gapCount=len(gaps), pending=pending, staged=sum(r["kind"] == "staged" for r in rows),
                  excluded=sum(r["kind"] == "skip" for r in rows), unresolved=len(state["unassigned"]),
                  waitingReceipt=sum(bool(r.get("sent")) for r in rows), modelCalls=0)
    result["pendingTurns"] = sorted(int(n) for n, r in state["turns"].items()
                                    if r["kind"] in PENDING or r.get("sent"))[:64]
    if external:
        result["unassignedTurns"] = [{"turnId": row["turnId"], "event": row["event"],
                                     "excluded": row["kind"] == "skip"} for row in state["unassigned"][:8]]
        result["excludedEvents"] = len(state.get("closedSkips", {}))
        if any(row["kind"] == "skip" for row in state["unassigned"]):
            result["exclusionHint"] = "仅在原轮次确实可核对时，用 sync exclude --turn N --turn-id ID 对应排除事件。"
        result["queue"] = [{"turn": int(t), "batchId": r["batchId"], "requestId": r["requestId"]}
                           for t, r in sorted(state["turns"].items(), key=lambda x: int(x[0]))
                           if r["kind"] in PENDING][:32]
    return result


def _drop(row, kind):
    # 断线中的未知请求只剩核对回执所需的标识和计数，再也不自动发送。
    row["kind"] = kind
    row.pop("body", None)
    if not row.get("sent"):
        for field in ("signature", "requestId", "batchId", "count", "links", "at", "atMs", "previous"):
            row.pop(field, None)


def prune(state, *, denied=False):
    changed = False
    for row in state["turns"].values():
        if row["kind"] not in PENDING:
            continue
        if denied or expired(state) or time.time() >= row["at"] + RETENTION:
            _drop(row, "seen")
            changed = True
    return changed


def pause(state, field, value):
    if state[field] == value:
        return
    if not suspended(state):
        state["pausedAt"] = utc_stamp()
        state["pauseStart"] = state["observed"]
    state[field] = value
    if not suspended(state):
        # 即使未收到暂停期的 Hook，下一次已知轮次之前的区间也不会被事后采集。
        for turn in range(state["pauseStart"] + 1, state["observed"] + 1):
            state["turns"].setdefault(str(turn), {"kind": "skip", "version": 1})
        state.update(fence=state["observed"], resumedAt=utc_stamp(), boundary=True)
        state.setdefault("intervals", []).append([state["pausedAt"], state["resumedAt"]])


def _event(row, event):
    if row["kind"] in ("saved", "skip"):
        return
    if EVENTS[event] > EVENTS.get(row.get("event"), 0):
        row["event"] = event
    if event == "interrupt" and row["kind"] in PENDING | {"unchanged"}:
        _drop(row, "seen")


def _exclude(row):
    insist(row["kind"] != "saved", "排除", "此轮已有正式回执，请在脉络内核对", "conflict")
    _drop(row, "skip")


def _version(row, version):
    if version <= row["version"] or row["kind"] == "skip":
        return
    insist(row["kind"] != "saved" and not row.get("sent"), "来源", "已有回执或提交在途，需先核对", "conflict")
    _drop(row, "seen")
    row.update(version=version, event="start", guided=False)


def _skip_next(state):
    if state["excludeNext"]:
        state["excludeNext"] = False
        return True
    return False


def _known(state, token):
    return next((int(n) for n, r in state["turns"].items() if token and r.get("turnId") == token), None)


def _skip_set(state):
    # 只认同一批已明确排除的事件。普通事件、事后追加的排除或另一段暂停都会使凭据失效。
    pending = state["unassigned"]
    if pending and all(r["kind"] == "skip" for r in pending):
        return digest([state["resumedAt"], sorted(r["turnId"] for r in pending)])
    return None


def settle_exclusions(state):
    # 新输入先由宿主按标识观察，再由原会话给出可靠数字轮次。只关闭排除标识，
    # 不把匿名事件猜成第几轮。未核对的数字空档和普通事件仍然挡住后续投递。
    marker = _skip_set(state)
    if not marker:
        return
    for n, row in state["turns"].items():
        if row.get("afterSkips") != marker or row["kind"] not in PENDING | {"unchanged"}:
            continue
        turn = int(n)
        if turn <= row["afterTurn"] or any(
                state["turns"].get(str(i), {}).get("kind", "seen") == "seen"
                for i in range(row["afterTurn"] + 1, turn)):
            continue
        closed = state.setdefault("closedSkips", {})
        for item in state["unassigned"]:
            closed[item["turnId"]] = turn
        state["unassigned"].clear()
        row.pop("afterSkips")
        row.pop("afterTurn")
        return


def _locate(state, data, action):
    token = data.get("turnId")
    if "turnId" in data:
        insist(isinstance(token, str) and re.fullmatch(r"[0-9a-f]{32}", token), "turnId", "需要匿名轮次标识")
    version = integer(data.get("sourceVersion", 1), "sourceVersion", 1)
    event = data.get("event", "start")
    insist(isinstance(event, str) and event in EVENTS, "event", "未知的来源事件")
    known = _known(state, token)
    loose = next((row for row in state["unassigned"] if row["turnId"] == token), None)
    if token in state.get("closedSkips", {}):
        # 迟到、改写与重放都不能使同一排除标识恢复为可采集来源。
        return None, {"kind": "skip", "version": version}, version, event
    if action in ("stage", "submit", "unchanged") and state["unassigned"]:
        insist(token and (loose or known), "来源", "尚有未定位事件，请先按匿名标识核对轮次", "conflict")
    turn = data.get("turn", known)
    if turn is None:
        insist(token and action in ("observe", "exclude"), "turn", "请明确原始轮次")
        if not loose:
            insist(len(state["unassigned"]) < 256, "来源", "请先核对未定位的轮次", "busy")
            # 孤立的终止事件可能迟到。保护该事件，但不能让它用掉下一次输入的排除许可。
            excluded = suspended(state) or (state["excludeNext"] if event != "start" else _skip_next(state))
            loose = dict(turnId=token, version=version, event=event, kind="skip" if excluded else "seen")
            if not excluded and action == "observe" and event == "start" and (marker := _skip_set(state)):
                loose.update(afterSkips=marker, afterTurn=state["observed"])
            state["unassigned"].append(loose)
        return None, loose, version, event
    turn = integer(turn, "turn", state["startTurn"] + 1, min(state["observed"] + 4096, 2**31 - 1))
    insist(not known or turn == known, "来源", "同一事件已对应另一轮", "conflict")
    old = state["turns"].get(str(turn))
    insist(not (token and old and old.get("turnId") not in (None, token)), "来源", "该轮已有另一来源", "conflict")
    if loose:
        state["unassigned"].remove(loose)
    if not old:
        if state["boundary"] and turn > state["observed"] and not any(
                r["kind"] != "skip" for r in state["unassigned"]):
            for n in range(state["observed"] + 1, turn):
                state["turns"][str(n)] = {"kind": "skip", "version": 1}
            state["boundary"] = False
        excluded = suspended(state) or (not loose and turn > state["observed"] and _skip_next(state))
        old = loose or {"kind": "seen", "version": version}
        if excluded:
            _exclude(old)
        state["turns"][str(turn)] = old
        state["observed"] = max(turn, state["observed"])
    elif loose:
        if loose["kind"] == "skip":
            _exclude(old)
        _version(old, loose["version"])
        _event(old, loose["event"])
    if token:
        old["turnId"] = token
    return turn, old, version, event


def _material(state, turn, doc):
    meta = header(doc)
    insist(meta["streamId"] == state["streamId"] and meta["mode"] == "incremental",
           "材料", "只接受原流的增量", "denied")
    insist(len(doc["batches"]) == 1, "材料", "每次只整理一轮的一批变化")
    batch = fields(doc["batches"][0], "batchId previous title changes")
    key(batch["batchId"], "batchId")
    key(batch["previous"], "previous")
    word(batch["title"], "title", 160)
    changes = batch["changes"]
    insist(isinstance(changes, list) and 1 <= len(changes) <= 64, "材料", "无变化时请直接登记判定")
    # 待办落盘前只允许 MTL 结构，跨批引用与顺序在正式预览再校验。
    last, links, seen = None, 0, set()
    for row in changes:
        fields(row, "id topic kind title summary source links")
        uid = key(row["id"], "id")
        insist(uid not in seen and key(row["kind"], "kind") in KINDS, "材料", "条目重复或类型无效")
        seen.add(uid)
        key(row["topic"], "topic")
        word(row["title"], "title", 160)
        word(row["summary"], "summary", 2400)
        last = _source(row["source"], "source", last)
        insist(last[0] == turn and row["source"]["role"] in ("user", "assistant"),
               "材料", "只接受本轮已经表达的发言", "denied")
        if turn > state["fence"] and state["resumedAt"]:
            insist(last[1] >= datetime.fromisoformat(state["resumedAt"]), "材料", "禁止回填暂停期", "denied")
        for begin, end in state.get("intervals", []):
            insist(not datetime.fromisoformat(begin) <= last[1] < datetime.fromisoformat(end),
                   "材料", "禁止回填暂停期", "denied")
        user = row["source"]["role"] == "user"
        insist(user or row["kind"] not in ("decision", "rejection"), "材料", "决定需要用户来源")
        insist(isinstance(row["links"], list) and len(row["links"]) <= 32, "关联", "请核对关联")
        for edge in row["links"]:
            fields(edge, "rel to")
            key(edge["to"], "to")
            rel = key(edge["rel"], "rel")
            insist(rel in RELATIONS and (user or rel not in ("adopts", "rejects")), "关联", "请核对来源和关系")
            links += 1
    return batch, len(changes), links


def record(state, action, data):
    if action == "exclude" and not ({"turn", "turnId"} & data.keys()):
        state["excludeNext"] = True
        return None, None
    turn, row, version, event = _locate(state, data, action)
    if action == "exclude":
        _exclude(row)
        return turn, row
    if row["kind"] == "skip":
        return turn, row
    if suspended(state):
        return turn, row
    if version < row["version"]:
        insist(action == "observe", "来源", "该来源已有更新版本", "conflict")
        return turn, row
    _version(row, version)
    if action == "observe":
        _event(row, event)
        return turn, row
    insist(row.get("event") != "interrupt", "来源", "发言曾被中断，请核对完成版本", "conflict")
    if action == "unchanged":
        insist(row["kind"] in ("seen", "unchanged") and not row.get("sent"), "来源", "已有另一判定", "conflict")
        row["kind"] = "unchanged"
        return turn, row
    doc = data["document"]
    batch, count, links = _material(state, turn, doc)
    signature = digest(doc)
    if row.get("signature"):
        insist(row["signature"] == signature, "来源", "同一版本已有不同判定", "conflict")
        if action == "submit" and row["kind"] == "staged":
            row["kind"] = "ready"
        return turn, row
    insist(row["kind"] == "seen", "来源", "同一版本已有不同判定", "conflict")
    insist(action != "stage" or state["recovery"], "来源", "没有待办保存许可", "denied")
    now = time.time()
    row.update(kind="staged" if action == "stage" else "ready", signature=signature,
               requestId="sync-" + digest([state["id"], turn, version, signature]), count=count, links=links,
               batchId=batch["batchId"], previous=batch["previous"], body=state["recovery"],
               at=int(now), atMs=int(now * 1000))
    return turn, row
