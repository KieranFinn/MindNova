"""外部访问的唯一操作表。没有文件路径、通用 HTTP 转发、模型任务或管理权限。"""
import asyncio
from datetime import timezone

from domain.mtl import Invalid, MAX_FILE, MAX_REQUEST, digest, fields, insist, integer, key, word
from domain.mtl_select import read_source, resolve
from domain.research import Connection
from services.research_service import ResearchService, seal


_ACTIONS = {
    "capabilities.describe": None, "connection.revoke": None, "research.preview": "append",
    "research.apply": "append", "research.receipt": "append", "research.changes": "read",
    "context.resolve": "read", "source.read": "source",
}
_OTHER = ("regions", "nodes", "knowledge", "figures", "lessons", "practice", "capsules", "free_area", "graph",
          "replay", "bigbang", "engineering")
_ARGUMENTS = {
    "capabilities.describe": ("", ""), "connection.revoke": ("", ""),
    "research.preview": ("document", "base"), "research.apply": ("document base requestId preview", ""),
    "research.receipt": ("requestId", "allowMissing"), "research.changes": ("", "after limit at topic headOnly"),
    "context.resolve": ("intent", "topic budget limit at throughTurn exclude omitSources"),
    "source.read": ("id permit", "at start end throughTurn"),
}
_ALLOWED = {"connection.pair", *_ACTIONS}


def catalogue(binding: Connection | None) -> dict:
    rows = []
    for name, scope in _ACTIONS.items():
        allowed = bool(binding and (not scope or scope in binding.permissions))
        state = "available" if allowed or name == "capabilities.describe" else ("unbound" if not binding else "denied")
        required, optional = _ARGUMENTS[name]
        rows.append({"operation": name, "requires": scope, "status": state, "paid": False,
                     "required": required.split(), "optional": optional.split()})
    rows.extend({"group": name, "status": "not_implemented", "planned": True} for name in _OTHER)
    rows.extend({"group": name, "status": "denied"} for name in ("model.invoke", "publish", "settings", "private-data"))
    return {"api": "1", "mtl": "0.1", "operations": rows, "localOnly": True, "modelCalls": 0,
            "maxFile": MAX_FILE, "maxRequest": MAX_REQUEST, "maxPerMinute": 60,
            "connection": None if not binding else {
                "alias": binding.alias, "permissions": list(binding.permissions),
                "expiresAt": binding.expires.replace(tzinfo=timezone.utc).isoformat()}}


def _public_receipt(result: dict, read: bool) -> dict:
    # 写入回执不包含内部 ID、其他客户端的条目和材料。只写端只知道本次写入量。
    keys = {"receipt", "requestId", "appliedAt", "status", "accepted", "originalAccepted", "skipped", "replayed", "revision"}
    if read:
        keys |= {"head", "total", "links"}
    return {k: v for k, v in result.items() if k in keys}


def _changed(project, data) -> dict:
    fields(data, "", optional="after limit at topic")
    after = integer(data.get("after", 0), "after")
    limit = integer(data.get("limit", 12), "limit", 1, 64)
    topic = key(data["topic"], "topic") if "topic" in data else None
    visible = [change for b in project.document["batches"] for change in b["changes"]]
    insist(after <= len(visible), "游标", "请重新读取当前进度", "conflict")
    result = []
    cursor = after
    for row in visible[after:]:
        cursor += 1
        if topic and row["topic"] != topic:
            continue
        result.append({k: row[k] for k in ("id", "topic", "kind", "title", "summary", "links")})
        if len(result) >= limit:
            break
    permitted = {r["id"] for r in visible[:cursor] if topic is None or r["topic"] == topic}
    for r in result:
        r["links"] = [edge for edge in r["links"] if edge["to"] in permitted]
    return {"items": result, "cursor": cursor, "more": cursor < len(visible), "revision": project.revision,
            "status": "ready" if result else "no_change"}


def _continuation(project) -> dict:
    """仅给同一流的读写者提供下一批的输入依据。时点视图不暴露后续新增主题。"""
    doc = project.document
    last = doc["batches"][-1]
    origin = last["changes"][-1]["source"]
    head = {k: v for k, v in doc.items() if k != "batches"}
    return {"header": {**head, "mode": "incremental"}, "previous": last["batchId"],
            "lastTurn": origin["turn"], "lastTurnStartedAt": origin["turnStartedAt"]}


def _ticket(binding: Connection, revision: int, uid: str) -> dict:
    return {"purpose": "excerpt", "connection": binding.id, "version": binding.version,
            "through": revision, "id": uid}


class ResearchGateway:
    def __init__(self, service: ResearchService):
        self.service, self.store = service, service.store
        self.audit = None

    async def call(self, packet: dict):
        fields(packet, "operation", optional="alias token input")
        name = key(packet["operation"], "operation")
        data = packet.get("input", {})
        insist(isinstance(data, dict), "input", "参数需要对象")
        if name == "capabilities.describe" and "token" not in packet and "alias" not in packet:
            fields(data, "")
            return catalogue(None)
        alias = key(packet.get("alias"), "alias")
        token = word(packet.get("token"), "token", 128)
        insist(len(token) >= 32, "授权", "请重新配对", "unauthorized")
        fingerprint = digest(["access", token])
        if name == "connection.pair":
            fields(data, "code")
            await self.store.lock()
            credential = word(data["code"], "code", 64)
            info = await self.store.pair(alias, digest(["pair", credential]), fingerprint)
            await self.store.commit()
            self.audit = (info, name)
            return catalogue(info)
        if name in ("connection.revoke", "research.apply"):
            await self.store.lock()
        binding = await self.store.authenticate(alias, fingerprint)
        self.audit = (binding, name if name in _ALLOWED else "unknown")
        insist(name in _ALLOWED, "操作", "该操作未开放", "denied")
        scope = _ACTIONS[name]
        insist(not scope or scope in binding.permissions, "操作", "本连接未获此项许可", "denied")
        if name == "capabilities.describe":
            fields(data, "")
            return catalogue(binding)
        if name == "connection.revoke":
            fields(data, "")
            await self.store.update(binding.id, "revoked")
            await self.store.commit()
            return {"status": "revoked"}
        if name == "research.apply":
            fields(data, "document base requestId preview")
            result = await self.service.apply(data, binding.id, binding)
            return _public_receipt(result, "read" in binding.permissions)
        if name == "research.preview":
            fields(data, "document", optional="base")
            result = await self.service.preview(data, binding.id, binding)
        elif name == "research.receipt":
            fields(data, "requestId", optional="allowMissing")
            insist(type(data.get("allowMissing", False)) is bool, "allowMissing", "请使用布尔值")
            receipt = await self.store.receipt(binding.id, key(data["requestId"], "requestId"))
            if receipt is None and data.get("allowMissing"):
                # 区分确定未提交与查询本身失败。只查当前连接自己的请求。
                result = {"requestId": data["requestId"], "status": "missing"}
            else:
                insist(receipt and receipt[1]["id"] == binding.stream, "回执", "没有找到对应回执", "unavailable")
                result = _public_receipt(receipt[1], "read" in binding.permissions)
        elif name == "research.changes" and "headOnly" in data:
            fields(data, "headOnly")
            insist(data["headOnly"] is True, "headOnly", "只查询最新进度时使用 true")
            insist("append" in binding.permissions, "操作", "需要当前脉络的读写许可", "denied")
            tip = await self.store.tip(binding.stream)
            result = {"items": [], "cursor": tip.total, "more": False, "revision": tip.revision, "status": "ready",
                      "continuation": {"header": {**tip.header, "mode": "incremental"}, "previous": tip.batch,
                                       "lastTurn": tip.last_turn, "lastTurnStartedAt": tip.last_time}}
        else:
            at = key(data["at"], "at") if "at" in data else None
            project = await self.store.get(binding.stream, at)
            if name == "research.changes":
                result = _changed(project, data)
                if "append" in binding.permissions and not result["more"]:
                    result["continuation"] = _continuation(project)
            elif name == "context.resolve":
                query = {k: v for k, v in data.items() if k != "at"}
                result = await asyncio.to_thread(resolve, project.document, query)
                result.update(through=project.revision, receiver=binding.alias, modelCalls=0)
                if "source" in binding.permissions:
                    for row in result["items"]:
                        row["permit"] = seal(_ticket(binding, project.revision, row["id"]), 300)
            elif name == "source.read":
                fields(data, "id permit", optional="at throughTurn start end")
                proof = word(data["permit"], "permit", 96)
                seal(_ticket(binding, project.revision, key(data["id"], "id")), 300, proof)
                result = read_source(project.document, {k: v for k, v in data.items() if k not in ("at", "permit")})
            else:
                raise Invalid("操作", "未实现", "not_implemented")
        # 结束读取快照，在交付前重新核验当前授权和连接版本。撤销/暂停使在途读取失效。
        await self.store.commit()
        current = await self.store.authenticate(alias, fingerprint)
        insist(current == binding, "授权", "读取范围已经改变", "unauthorized")
        return result
