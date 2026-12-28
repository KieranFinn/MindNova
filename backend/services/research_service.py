"""本机研究脉络。配对、可见范围和内容是三个分别校验的输入。"""
import asyncio
from datetime import timedelta
import hashlib
import hmac
import re
import secrets
import time
from uuid import uuid4

from domain.datetime_utils import naive_utc, utc_now
from domain.mtl import Invalid, MAX_FILE, canonical, decode, digest, fields, header, insist, integer, key, plan, word
from domain.mtl_select import resolve
from domain.research import Connection, ResearchStore

# 进程重启时，未提交的预览与短期出处许可自然过期。已保存的回执不依赖这些临时许可。
_SIGNING = secrets.token_bytes(32)
OWNER = "host"
_GRANTS = {"append", "read", "source"}


def seal(claim: dict, ttl: int, proof: str | None = None) -> str:
    now = int(time.time())
    if proof is not None:
        insist(isinstance(proof, str) and re.fullmatch(r"[0-9]{1,12}\.[0-9a-f]{64}", proof),
               "凭据", "需要重新预览", "conflict")
        expires = int(proof.split(".", 1)[0])
    else:
        expires = now + ttl
    mac = hmac.new(_SIGNING, canonical([expires, claim]).encode(), hashlib.sha256).hexdigest()
    token = f"{expires}.{mac}"
    if proof is not None:
        insist(now < expires and hmac.compare_digest(token, proof), "凭据", "范围或内容已变化，请重新预览", "conflict")
    return token


def permissions(info: Connection) -> dict:
    return {"id": info.id, "alias": info.alias, "client": info.client, "state": info.state, "stream": info.stream,
            "permissions": list(info.permissions), "expiresAt": info.expires.isoformat() + "Z", "paired": info.paired}


def _material(body) -> dict:
    if isinstance(body, str):
        insist(len(body.encode()) <= MAX_FILE, "文件", "超过 512 KiB")
        return decode(body.encode())
    insist(isinstance(body, dict), "document", "缺少完整文档")
    return body


class ResearchService:
    def __init__(self, store: ResearchStore):
        self.store = store

    async def overview(self):
        return {"streams": await self.store.listing(), "connections": [permissions(i) for i in await self.store.connections()]}

    async def detail(self, sid: str, at: str | None = None) -> dict:
        entry = await self.store.get(key(sid, "id"), key(at, "at") if at is not None else None)
        return {"document": entry.document, "revision": entry.revision, "receipts": entry.receipts}

    async def preview(self, body: dict, actor=OWNER, binding: Connection | None = None):
        fields(body, "document", optional="stream base")
        document = _material(body["document"])
        meta = header(document)
        project = await self._bound(body.get("stream"), meta, binding)
        revision = project.revision if project else 0
        if "base" in body:
            insist(integer(body["base"], "base") == revision, "base", "研究记录已更新", "conflict")
        diff = plan(document, project.document if project else None)
        token = seal(self._claim(document, project, actor, binding), 600)
        return {"preview": token, "base": revision, "added": diff.added, "skipped": diff.skipped,
                "links": diff.links, "changes": diff.changes, "status": "ready" if diff.added else "no_change"}

    @staticmethod
    def _claim(document, project, actor, binding):
        return {"function": "research.apply", "actor": actor, "scope": project.id if project else None,
                "base": project.revision if project else 0, "signature": digest(document),
                "connectionVersion": binding.version if binding else None}

    async def _bound(self, sid, meta, binding):
        if binding:
            insist(sid is None, "研究", "外部请求不接受内部目标", "unauthorized")
            sid = binding.stream
        if sid is None:
            insist(not await self.store.match(meta["streamId"]), "研究", "此来源已经接入，请选择原脉络继续", "conflict")
            return None
        return await self.store.get(key(sid, "stream"))

    async def apply(self, body: dict, actor=OWNER, binding: Connection | None = None):
        fields(body, "document preview base requestId", optional="stream")
        request_id = key(body["requestId"], "requestId")
        document = _material(body["document"])
        base = integer(body["base"], "base")
        signature = digest({"document": document, "stream": body.get("stream"), "base": base})
        if not binding:
            await self.store.lock()
        previous = await self.store.receipt(actor, request_id)
        if previous:
            insist(previous[0] == signature, "requestId", "该请求编号属于另一份内容", "conflict")
            return {**previous[1], "replayed": True, "originalAccepted": previous[1]["accepted"], "accepted": 0}
        meta = header(document)
        project = await self._bound(body.get("stream"), meta, binding)
        insist(base == (project.revision if project else 0), "base", "出现新材料，请重新预览", "conflict")
        proof = word(body["preview"], "preview", 96)
        seal(self._claim(document, project, actor, binding), 600, proof)
        diff = plan(document, project.document if project else None)
        result = await self.store.append(project, actor, request_id, signature, diff, document["topics"])
        await self.store.commit()
        return result

    async def context(self, sid: str, body: dict):
        query = dict(body)
        at = query.pop("at", None)
        project = await self.store.get(key(sid, "id"), key(at, "at") if at is not None else None)
        result = await asyncio.to_thread(resolve, project.document, query)
        return {**result, "through": project.revision, "receiver": "local", "modelCalls": 0}

    async def withdraw(self, sid: str, body: dict) -> dict:
        fields(body, "revision")
        await self.store.lock()
        await self.store.remove(key(sid, "id"), integer(body["revision"], "revision", 1))
        await self.store.commit()
        return {"ok": True}

    async def connect(self, sid: str, body: dict):
        fields(body, "alias client permissions days")
        alias = word(body["alias"], "alias", 32)
        insist(re.fullmatch(r"[a-z][a-z0-9-]{1,31}", alias), "alias", "用小写字母开头，可加数字或短横线")
        client = word(body["client"], "client", 64)
        requested = body["permissions"]
        insist(isinstance(requested, list) and 0 < len(requested) <= 3 and
               all(isinstance(v, str) and v in _GRANTS for v in requested) and len(set(requested)) == len(requested),
               "权限", "请选择一组有效范围")
        insist("source" not in requested or "read" in requested, "权限", "回读摘录需要读取许可")
        days = integer(body["days"], "days", 1, 90)
        await self.store.lock()
        await self.store.get(key(sid, "id"))
        active = [i for i in await self.store.connections() if i.state in ("paused", "active")]
        insist(len(active) < 48, "连接", "请先撤销不再需要的连接")
        insist(all(i.alias != alias for i in active), "别名", "别名已在其他授权中使用", "conflict")
        now = naive_utc(utc_now())
        cid, code = str(uuid4()), secrets.token_urlsafe(24)
        info = Connection(cid, sid, alias, client, tuple(requested), "active", now + timedelta(days=days), 1, False)
        await self.store.create(info, digest(["pair", code]), now + timedelta(minutes=5))
        await self.store.commit()
        return {"id": cid, "code": code, "seconds": 300}

    async def control(self, cid: str, body: dict):
        fields(body, "action")
        next_state = {"pause": "paused", "resume": "active", "revoke": "revoked"}
        action = key(body["action"], "action")
        insist(action in next_state, "操作", "连接操作无效")
        await self.store.lock()
        await self.store.update(key(cid, "连接"), next_state[action])
        await self.store.commit()
        return {"ok": True}
