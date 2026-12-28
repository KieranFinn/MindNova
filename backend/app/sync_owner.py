"""本机所有者管理。连接权限以研究库为准，队列只提供该连接的匿名进度。"""
import asyncio
from datetime import datetime
import re

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from domain.datetime_utils import naive_utc
from domain.mtl import Invalid, fields, insist, integer, key
from domain.research import Connection
from infra.research_schema import DBResearch
from services.research_service import ResearchService


def _core():
    # 其他平台与未启用本机研究管理的程序无需装入 Mac 文件锁、套接字。
    from app import sync_core
    return sync_core


_ERRORS = {
    "busy": "本机待办正忙，请稍后刷新。",
    "conflict": "来源或前序已变化，请先核对绑定和接入凭据。",
    "denied": "请核对连接权限、本机凭据及有效期。",
    "unauthorized": "连接权限已变化，请刷新后核对。",
    "expired": "连接已过期，请重新配对。",
    "offline": "本机工具暂不可用，请刷新后核对待办。",
    "unavailable": "找不到这项绑定，请刷新后核对。",
    "invalid": "请核对会话标识、轮次和待办状态。",
    "unbound": "该连接或会话已有其他绑定，请核对后操作。",
    "paused": "此会话已暂停。请先刷新核对。",
    "stale": "原始资料不足，请回到原会话核对。",
}


def _failure(code):
    # 不把外部调用的原始错误、路径、凭据、来源或请求正文交给界面。
    if not isinstance(code, str) or code not in _ERRORS:
        code = "busy"
    return Invalid("会话同步", _ERRORS[code], code)


async def _call(name, *args):
    # 写入和重试会回到本进程的研究套接字。不能占用事件循环或持有数据库事务。
    try:
        return await asyncio.to_thread(lambda: getattr(_core(), name)(*args))
    except Invalid as error:
        raise _failure(error.code) from None
    except Exception:
        raise _failure("busy") from None


async def connection_changed(info: Connection, action: str) -> bool:
    """正式权限已提交。队列失效失败不得把成功的撤销报告成失败。"""
    if not info.paired or not {"read", "append"}.issubset(info.permissions):
        return True
    stamp = naive_utc(info.expires).isoformat() + "Z"
    # 撤权不可逆，同一授权期限内重试清除是安全的。不要重放可能已被下一次操作覆盖的暂停或恢复。
    try:
        try:
            await _call("owner_connection", info.alias, action, stamp)
        except Invalid as exc:
            if action != "revoke" or exc.code != "busy":
                return False
            await _call("owner_connection", info.alias, action, stamp)
        return True
    except Invalid:
        return False


def _matches(row: dict, info: Connection, origin: str) -> bool:
    if row.get("alias") != info.alias or row.get("streamId") != origin or row.get("state") == "unbound":
        return False
    try:
        expires = datetime.fromisoformat(row["expiresAt"])
    except (ValueError, TypeError, KeyError):
        return False
    return expires.tzinfo is not None and naive_utc(expires) == naive_utc(info.expires)


_COUNTS = "startTurn observed checked confirmed pending staged waitingReceipt excluded revision cursor lastAccepted unresolved".split()
_FLAGS = "excludeNext recovery paused connectionPaused".split()
_STATES = {"active", "paused", "expired", "denied", "conflict", "offline", "pending"}


def _view(row: dict, info: Connection):
    # 明确列出可见字段。原始会话号、文件路径、请求、正文、凭据和错误详情永不转发。
    state = info.state if info.state != "active" else row["state"]
    insist(re.fullmatch(r"[0-9a-f]{12}", key(row.get("threadTag"), "会话指纹")),
           "会话指纹", "无法核对本机来源", "unavailable")
    gaps = [integer(n, "待核对轮次", 1) for n in row["gaps"][:64]]
    return {
        "connectionId": info.id, "id": key(row["id"], "绑定"), "host": key(row["host"], "宿主"),
        "threadTag": row["threadTag"], "mode": "on_demand",
        "state": state if state in _STATES else "denied",
        "gaps": gaps, "gapCount": integer(row.get("gapCount", len(gaps)), "缺口数", len(gaps)),
        "pendingTurns": [integer(n, "待交轮次", 1) for n in row.get("pendingTurns", [])[:64]],
        **{field: integer(row.get(field, 0), "进度") for field in _COUNTS},
        **{field: row.get(field) is True for field in _FLAGS},
        "lastDelayMs": None if row.get("lastDelayMs") is None else integer(row["lastDelayMs"], "接入用时", 0, 2**53-1),
        "lastReceipt": key(row["lastReceipt"], "回执") if row.get("lastReceipt") else None,
        "lastSuccess": datetime.fromisoformat(row["lastSuccess"]).isoformat() if row.get("lastSuccess") else None,
    }


class SyncOwner:
    def __init__(self, db: AsyncSession, service: ResearchService):
        self.db, self.service = db, service

    async def _connections(self):
        result = await self.service.store.connections()
        await self.service.store.commit()
        return result

    async def _scope(self, sid: str):
        # 只取外部流标识，刷新状态无需加载历史材料。
        origin = await self.db.scalar(select(DBResearch.origin).where(DBResearch.id == key(sid, "研究")))
        insist(origin, "研究", "当前研究材料不可用", "unavailable")
        rows = await self._connections()
        return origin, {info.id: info for info in rows if info.stream == sid and info.paired
                        and info.state in ("active", "paused", "expired")
                        and {"read", "append"}.issubset(info.permissions)}

    async def listing(self, sid: str):
        origin, connections = await self._scope(sid)
        rows = await _call("owner_list") if connections else []
        if rows:
            origin, connections = await self._scope(sid)
        items = [_view(row, info) for info in connections.values() for row in rows if _matches(row, info, origin)]
        return {"stream": sid, "origin": origin if connections else None, "bindings": items}

    async def change(self, sid: str, data: dict, online: bool):
        command = key(data.get("action"), "操作")
        if command == "bind":
            fields(data, "connectionId action host thread consent recovery")
            insist(data["consent"] is True and type(data["recovery"]) is bool,
                   "绑定", "请先确认本次授权范围")
        else:
            fields(data, "connectionId action bindingId", optional="turn" if command == "exclude" else "")
            insist(command in ("pause", "resume", "exclude", "retry", "flush", "unbind"),
                   "会话同步", "操作无效")
        origin, connections = await self._scope(sid)
        info = connections.get(key(data["connectionId"], "连接"))
        insist(info and (info.state == "active" or command == "unbind"),
               "绑定", "请核对该脉络的配对和读写权限", "denied")
        insist(online or command in ("pause", "exclude", "unbind"), "绑定", _ERRORS["offline"], "offline")
        if command == "bind":
            thread = key(data["thread"], "会话")
            insist(data["host"] == "codex" and re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", thread)
                   and thread.strip("-0"), "绑定", "请核对 Codex 原会话 ID")
            result = await _call("execute", "bind", {
                "host": "codex", "thread": thread,
                "alias": info.alias, "streamId": origin, "scope": "direct", "consent": True,
                "recovery": data["recovery"],
            })
            if result.get("ok") is not True:
                raise _failure(result.get("code"))
            insist(_matches(result.get("result", {}), info, origin),
                   "绑定", "连接或来源已变化，请重新核对", "conflict")
        else:
            bid = key(data["bindingId"], "绑定")
            rows = await _call("owner_list")
            insist(any(row.get("id") == bid and _matches(row, info, origin) for row in rows),
                   "绑定", "请刷新后核对会话绑定", "unavailable")
            turn = integer(data["turn"], "轮次", 1) if "turn" in data else None
            result = await _call("owner_control", bid, command, turn)
            if command == "exclude" and turn is not None and result.get("excludedTurn") is False:
                raise Invalid("单轮排除", "原请求已有正式回执，已接入的记录保留。", "conflict")
        # 动作已受理，提交结果以刷新后对应的正式回执为准。
        return {"ok": True, "stream": sid, "connectionId": info.id}

    async def control(self, cid: str, body: dict):
        before = next((info for info in await self._connections() if info.id == cid), None)
        result = await self.service.control(cid, body)
        if before and not await connection_changed(before, body["action"]):
            result["syncWarning"] = True
        return result

    async def withdraw(self, sid: str, body: dict):
        links = [info for info in await self._connections() if info.stream == sid]
        result = await self.service.withdraw(sid, body)
        if links and not all(await asyncio.gather(*(connection_changed(info, "revoke") for info in links))):
            result["syncWarning"] = True
        return result
