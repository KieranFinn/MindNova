"""同一条流内批次只追加。正文只存一份，内部回执和外部连接按各自身份核对。"""
from datetime import datetime
import json
from uuid import uuid4

from sqlalchemy import delete, select, text
from sqlalchemy.exc import IntegrityError, OperationalError

from domain.datetime_utils import naive_utc, utc_now
from domain.mtl import Invalid, Plan, canonical, insist
from domain.research import Connection, Project, ResearchTip
from infra.repositories.base import SQLiteRepository
from infra.research_schema import DBResearch as Stream, DBBatch as Batch, DBReceipt as Receipt, DBConnection as Link


def stamp(t):
    return naive_utc(t).isoformat(timespec="milliseconds") + "Z"


def _connection(row) -> Connection:
    insist(row, "连接", "请重新核对当前授权", "unauthorized")
    status = row.state
    if status != "revoked" and row.expires_at <= naive_utc(utc_now()):
        status = "expired"
    return Connection(row.id, row.stream, row.alias, row.client, tuple(row.permissions.split()),
                      status, row.expires_at, row.version, bool(row.secret))


class ResearchRepository(SQLiteRepository):
    async def lock(self) -> None:
        # 加锁前不读权限或版本，等待者在前一笔提交后重新核对。只用于独立研究请求。
        try:
            await self.db.execute(text("BEGIN IMMEDIATE"))
        except OperationalError:
            raise Invalid("研究", "暂时忙，请按原编号重试", "busy")

    async def commit(self) -> None:
        try:
            await self.db.commit()
        except (IntegrityError, OperationalError):
            await self.db.rollback()
            raise Invalid("研究", "写入状态有变化，请先查询回执", "conflict")

    async def listing(self) -> list[dict]:
        rows = await self.db.scalars(select(Stream).order_by(Stream.updated_at.desc()))
        return [{"id": row.id, "title": row.title, "revision": row.revision, "head": row.head,
                 "count": row.total, "links": row.links, "topics": json.loads(row.topics),
                 "updatedAt": stamp(row.updated_at)} for row in rows]

    async def match(self, origin: str) -> bool:
        return bool(await self.db.scalar(select(Stream.id).where(Stream.origin == origin)))

    async def tip(self, stream: str) -> ResearchTip:
        # 单次快照只取当前流的元信息与尾批。旧时点仍走 get(at)，不得带出后续主题。
        query = select(Stream.revision, Stream.total, Stream.header, Stream.topics, Stream.head, Batch.content).join(
            Batch, (Batch.stream == Stream.id) & (Batch.revision == Stream.revision)
        ).where(Stream.id == stream, Batch.batch_id == Stream.head, Batch.total == Stream.total)
        row = (await self.db.execute(query)).one_or_none()
        insist(row, "研究", "当前研究材料不可用", "unavailable")
        header = {**json.loads(row.header), "topics": json.loads(row.topics)}
        source = json.loads(row.content)["changes"][-1]["source"]
        return ResearchTip(row.revision, row.total, header, row.head, source["turn"], source["turnStartedAt"])

    async def get(self, stream: str, at: str | None = None) -> Project:
        row = await self.db.get(Stream, stream, populate_existing=True)
        insist(row, "研究", "当前研究材料不可用", "unavailable")
        limit = row.revision
        if at is not None:
            limit = await self.db.scalar(select(Batch.revision).where(Batch.stream == stream, Batch.batch_id == at))
            insist(limit, "时点", "该时点不可用", "unavailable")
        query = select(Batch).where(Batch.stream == stream, Batch.revision <= limit).order_by(Batch.revision)
        records = list(await self.db.scalars(query))
        insist(records and len(records) == limit, "研究", "来源不完整", "unavailable")
        receipts, topics, batches = [], {}, []
        for b in records:
            receipts.append({"batchId": b.batch_id, "revision": b.revision, "receipt": b.receipt, "accepted": b.added,
                             "total": b.total, "links": b.links, "appliedAt": stamp(b.applied_at), "mode": b.mode})
            topics.update(json.loads(b.topics))
            batches.append(json.loads(b.content))
        doc = {**json.loads(row.header), "topics": topics, "batches": batches}
        return Project(stream, limit, doc, receipts, records[-1].total, records[-1].links)

    async def receipt(self, author: str, request_id: str):
        log = await self.db.get(Receipt, (author, request_id))
        return (log.signature, json.loads(log.result)) if log else None

    async def append(self, project: Project | None, author: str, request_id: str,
                     signature: str, diff: Plan, topics: dict) -> dict:
        now = naive_utc(utc_now())
        sid = project.id if project else str(uuid4())
        row = await self.db.get(Stream, sid, populate_existing=True) if project else None
        if project:
            insist(row and row.revision == project.revision, "研究", "进度已更新", "conflict")
        else:
            insist(diff.added, "文档", "没有新材料", "no_change")
            row = Stream(id=sid, origin=diff.meta["streamId"], header=canonical(diff.meta), topics="{}",
                         title=diff.meta["title"], revision=0, total=0, links=0, updated_at=now)
            self.db.add(row)
        known = json.loads(row.topics)
        receipt = str(uuid4())
        for batch in diff.new:
            ids = {r["topic"] for r in batch["changes"]}
            added_topics = {k: topics[k] for k in ids if k not in known}
            known.update(added_topics)
            row.revision += 1
            row.total += len(batch["changes"])
            row.links += sum(len(c["links"]) for c in batch["changes"])
            row.head = batch["batchId"]
            row.topics, row.updated_at = canonical(known), now
            self.db.add(Batch(stream=sid, batch_id=row.head, revision=row.revision, content=canonical(batch),
                              topics=canonical(added_topics), mode=diff.meta["mode"], author=author, receipt=receipt,
                              added=len(batch["changes"]), total=row.total, links=row.links, applied_at=now))
        result = {"id": sid, "revision": row.revision, "total": row.total, "links": row.links, "head": row.head,
                  "accepted": diff.added, "skipped": diff.skipped, "receipt": receipt, "requestId": request_id,
                  "appliedAt": stamp(now), "status": "saved" if diff.added else "no_change"}
        self.db.add(Receipt(stream=sid, author=author, request_id=request_id, signature=signature, result=canonical(result)))
        return result

    async def remove(self, stream: str, revision: int) -> None:
        deleted = await self.db.execute(delete(Stream).where(Stream.id == stream, Stream.revision == revision))
        insist(deleted.rowcount == 1, "研究", "进度已改变，请重新核对", "conflict")
        for table in (Link, Batch, Receipt):
            await self.db.execute(delete(table).where(table.stream == stream))

    async def connections(self):
        return [_connection(row) for row in await self.db.scalars(select(Link).order_by(Link.expires_at.desc()))]

    async def create(self, info: Connection, pairing: str, until: datetime) -> None:
        self.db.add(Link(id=info.id, stream=info.stream, alias=info.alias, client=info.client, state="active",
                         permissions=" ".join(info.permissions), expires_at=info.expires, pairing=pairing,
                         pair_until=until, version=1))

    async def update(self, cid: str, state: str) -> None:
        row = await self.db.get(Link, cid)
        insist(row and row.state != "revoked", "连接", "连接已失效", "unavailable")
        row.state, row.version = state, row.version + 1
        if state == "revoked":
            row.secret, row.pairing, row.pair_until = None, None, None

    async def pair(self, alias: str, pairing: str, secret: str):
        now = naive_utc(utc_now())
        row = await self.db.scalar(select(Link).where(Link.alias == alias, Link.pairing == pairing,
            Link.pair_until > now, Link.state == "active", Link.expires_at > now, Link.secret.is_(None)))
        info = _connection(row)
        row.pairing, row.pair_until, row.secret = None, None, secret
        return info

    async def authenticate(self, alias: str, secret: str):
        row = await self.db.scalar(select(Link).where(Link.alias == alias, Link.secret == secret,
            Link.state == "active", Link.expires_at > naive_utc(utc_now())).execution_options(populate_existing=True))
        return _connection(row)
