"""小范围对照读取与成果来源复核。每次只取文字片段，完整模型输入另行核对。"""
import json
from dataclasses import replace

from sqlalchemy import case, func, select
from sqlalchemy.orm import aliased

from domain.analysis import BigBangReport
from domain.datetime_utils import naive_utc
from domain.report_content import SECTIONS
from domain.evidence import content_revision
from domain.message import Message, OFFLINE_NOTE
from infra.db import (
    DBCapsuleAdoption, DBFigure, DBKnowledgeCard, DBMessage, DBNode, DBSemanticRelation as Edge, DBStep,
)
from infra.repositories.base import SQLiteRepository
from infra.repositories.study import practice_disputed
from infra.schema import DBStudy

_MAX_MESSAGES = 480
_MAX_ASKS = 1200
_PREVIEW = 1100


def _explanations(spec: str) -> list[str]:
    # 页面代码、几何、参数状态不当成讲解。旧图或截断的备份跳过这一项即可。
    try:
        obj = json.loads(spec)
    except (TypeError, ValueError, RecursionError):
        return []
    walk = obj.get("walk") if isinstance(obj, dict) else None
    if not isinstance(walk, dict) or not isinstance(walk.get("steps"), list):
        return []
    lines = []
    for entry in walk["steps"][:20]:
        if isinstance(entry, dict):
            lines.append(" ".join(v[:240] for v in entry.values() if isinstance(v, str))[:600])
    return lines


def unpack(raw: str) -> dict:
    """保留旧版可核对的正文。单条损坏不能使整个目录、历史或下次判断不可用。"""
    invalid = {"overview": "这份旧记录的格式已无法核对。", "unavailable": True, "source_ids": []}
    try:
        data = json.loads(raw)
        if not isinstance(data, dict) or not isinstance(data.get("overview"), str):
            return invalid
        refs, scope, checks = data.get("source_ids", []), data.get("scope", {}), data.get("checks", [])
        if (not isinstance(refs, list) or not all(isinstance(mid, str) for mid in refs)
                or not isinstance(scope, dict) or not isinstance(checks, list) or not all(type(i) is int for i in checks)):
            return invalid
        if "insight" in data and (not scope or not isinstance(data["insight"], dict)):
            return invalid
        for key in SECTIONS:
            items = data.get(key) or []
            if not isinstance(items, list) or not all(isinstance(row, dict) for row in items):
                data.pop(key, None)
                continue
            for row in items:
                cited = row.get("source_ids") or []
                if not isinstance(cited, list) or not all(isinstance(mid, str) for mid in cited):
                    return invalid
                refs.extend(cited)
        data["source_ids"] = list(dict.fromkeys(refs))
        if scope and set(data["source_ids"]) != set(scope):
            return invalid
        if "stats" in data:
            stats = data["stats"]
            if (not isinstance(stats, dict) or not isinstance(stats.get("coverage"), dict)
                    or any(not isinstance(stats.get(key), list) for key in ("dense", "sparse"))):
                data.pop("stats")
        return data
    except (ValueError, AttributeError, TypeError, RecursionError):
        return invalid


def _hidden(item: BigBangReport) -> BigBangReport:
    return replace(item, stale=True, content={
        "overview": "这次 Big Bang 的依据已经撤回、改写或标为存疑，已隐藏派生内容。",
        "unavailable": True, "source_ids": [],
    })


async def readable(db, reports: list[BigBangReport]) -> list[BigBangReport]:
    """回放、目录和导出各自调用相同的读取方法。原文、收纳批次和活动至少要同时可见。"""
    if not reports:
        return reports
    region_id = reports[0].region_id
    ids = {mid for item in reports for mid in item.content.get("source_ids", []) if isinstance(mid, str)}
    strict = {mid for item in reports for mid in item.content.get("scope", {})}
    checks = {seq for item in reports for seq in item.content.get("checks", []) if type(seq) is int}
    message_scopes, admitted_at = {}, {}
    if ids or strict:
        # 新成果每次最多依赖八条消息；旧成果只需核对仍在当前区域的编号。
        for full, work in ((True, list(strict)), (False, list(ids - strict))):
            for start in range(0, len(work), 400):
                fields = [DBMessage.id, DBNode.id, DBCapsuleAdoption.step_seq, DBStep.created_at]
                if full:
                    fields.append(DBMessage.content)
                rows = await db.execute(
                    select(*fields).select_from(DBMessage).join(DBNode, DBNode.id == DBMessage.node_id)
                    .outerjoin(DBCapsuleAdoption, (DBCapsuleAdoption.node_id == DBMessage.node_id)
                               & (DBCapsuleAdoption.region_id == region_id) & DBCapsuleAdoption.returned_by.is_(None))
                    .outerjoin(DBStep, DBStep.seq == DBCapsuleAdoption.step_seq)
                    .where(DBMessage.id.in_(work[start:start+400]), DBNode.region_id == region_id,
                           DBMessage.status == "completed", DBNode.virtual.is_(False)))
                for row in rows:
                    message_scopes[row[0]] = [row[1], row[2], content_revision(row[4]) if full else ""]
                    if row[3] is not None:
                        admitted_at[row[0]] = naive_utc(row[3])
    live = {}
    if checks:
        disputed = practice_disputed(region_id)
        order = list(checks)
        for start in range(0, len(order), 400):
            facts = await db.execute(
                select(DBStudy.seq, DBStudy.message_id, DBStudy.node_id, DBStudy.adoption, DBStudy.source_revision)
                .join(DBStep, DBStep.seq == DBStudy.seq).where(
                    DBStep.region_id == region_id, DBStep.kind == "study", DBStudy.region_id == region_id,
                    DBStudy.actor == "user", DBStudy.schema_version == 1, DBStudy.seq.in_(order[start:start+400]),
                    (DBStudy.kind == "figure.experiment") | ((DBStudy.kind == "practice.answered") & ~disputed)))
            for seq, mid, node, adoption, revision in facts:
                if message_scopes.get(mid) == [node, adoption or None, revision]:
                    live[seq] = mid
    allowed = []
    for item in reports:
        body = item.content
        changed = (
            any(mid not in message_scopes for mid in body.get("source_ids", []))
            or any(message_scopes.get(mid) != expected for mid, expected in body.get("scope", {}).items())
            or any(mid in admitted_at and admitted_at[mid] > naive_utc(item.created_at) for mid in body.get("source_ids", []))
            or any(live.get(seq) not in body.get("scope", {}) for seq in body.get("checks", []))
        )
        allowed.append(_hidden(item) if changed else item)
    return allowed


class BigBangInputs(SQLiteRepository):
    async def report_details(self, item: BigBangReport) -> tuple[list[tuple[str, str, str, int, str]], int]:
        ids = item.content.get("source_ids", [])
        visible = (DBNode.region_id == item.region_id, DBNode.virtual.is_(False), DBMessage.status == "completed")
        sources = {}
        for start in range(0, len(ids), 400):
            rows = await self.db.execute(
                select(DBMessage.id, DBNode.id, DBNode.title, DBMessage.seq, DBMessage.role)
                .select_from(DBMessage).join(DBNode, DBNode.id == DBMessage.node_id)
                .where(*visible, DBMessage.id.in_(ids[start:start+400])))
            sources.update((row[0], tuple(row)) for row in rows)
        generated_at = naive_utc(item.created_at)
        total, after = (await self.db.execute(
            select(func.count(), func.sum(case((DBMessage.created_at > generated_at, 1), else_=0)))
            .select_from(DBMessage).join(DBNode, DBNode.id == DBMessage.node_id)
            .where(*visible, DBMessage.role == "assistant"))).one()
        origin = item.content.get("stats", {}).get("rounds")
        change = max(total - origin, 0) if type(origin) is int and origin >= 0 else 0
        return [sources[mid] for mid in ids if mid in sources], max(int(after or 0), change)

    async def report_sample(self, region_id: str, anchors: list[str]) -> tuple[list[Message], dict[str, int]]:
        """取最近问答与实际参与的旧题锚点。按有界窗口读，不随区域总长度传输整库。"""
        target = aliased(DBMessage)
        latest = (
            select(target.id).join(DBNode, DBNode.id == target.node_id)
            .where(DBNode.region_id == region_id, DBNode.virtual.is_(False), target.status == "completed")
            .order_by(target.created_at.desc(), target.seq.desc(), target.id.desc()).limit(_MAX_MESSAGES)
        )
        chosen = DBMessage.id.in_(latest)
        if anchors:
            # 回到数月前的旧题也能调到当时的问题。请求编号优先；老记录按同节点紧邻问答。
            source = aliased(DBMessage)
            prior = aliased(DBMessage)
            seen = select(prior.id).join(source, (source.node_id == prior.node_id) & (
                (source.request_id == prior.request_id) | ((source.request_id.is_(None)) & (source.seq == prior.seq + 1))
            )).where(source.id.in_(anchors), prior.role == "user")
            chosen = chosen | DBMessage.id.in_(anchors) | DBMessage.id.in_(seen)
        rows = await self.db.execute(
            select(DBMessage.id, DBMessage.node_id, DBMessage.role, func.substr(DBMessage.content, 1, _PREVIEW),
                   DBMessage.created_at, DBMessage.seq, DBMessage.status, DBMessage.request_id)
            .join(DBNode, DBNode.id == DBMessage.node_id)
            .where(DBNode.region_id == region_id, DBNode.virtual.is_(False), chosen,
                   DBMessage.status == "completed", DBMessage.role.in_(("user", "assistant")),
                   func.substr(DBMessage.content, -len(OFFLINE_NOTE)) != OFFLINE_NOTE))
        messages = [Message(*row) for row in rows if row[3].strip()]
        # 只把实际的问答和收纳步骤作跳转目标。推算记录不能证明某个操作发生过。
        index = await self.db.execute(
            select(DBStep.seq, DBStep.data).where(
                DBStep.region_id == region_id, DBStep.kind.in_(("ask", "capsule")), DBStep.inferred.is_(False))
            .order_by(DBStep.seq.desc()).limit(_MAX_ASKS))
        steps = {}
        for seq, data in index:
            try:
                info = json.loads(data)
                for item in info.get("asked", [info]):
                    if isinstance(item, dict) and isinstance(item.get("answer"), str):
                        steps.setdefault(item["answer"], seq)
            except (ValueError, RecursionError, AttributeError, TypeError):
                continue
        return messages, steps

    async def report_exclusions(self, region_id: str) -> tuple[list[str], set[frozenset[str]]]:
        links = set()
        snippets = []
        for left, right, reason, mechanism in await self.db.execute(
                select(Edge.from_id, Edge.to_id, Edge.reason, Edge.mechanism)
                .where(Edge.region_id == region_id, Edge.status == "active")):
            links.add(frozenset((left, right)))
            snippets.append(reason + " " + mechanism)
        snippets.extend(await self.db.scalars(
            select(func.substr(DBKnowledgeCard.content, 1, 600)).where(DBKnowledgeCard.region_id == region_id)
            .order_by(DBKnowledgeCard.created_at.desc()).limit(120)))
        # 对照只在本地去重。仅从可见的当前图里读取案例讲解。
        figures = await self.db.scalars(
            select(DBFigure.spec).join(DBNode, DBFigure.node_id == DBNode.id)
            .where(DBNode.region_id == region_id, DBNode.virtual.is_(False), func.length(DBFigure.spec) <= 65536)
            .order_by(DBNode.last_active_at.desc(), DBFigure.id).limit(24))
        for spec in figures:
            snippets.extend(_explanations(spec))
        return snippets, links

    async def report_check_live(self, region_id: str, seq: int) -> bool:
        return bool(await self.db.scalar(select(DBStudy.seq).where(
            DBStudy.region_id == region_id, DBStudy.seq == seq,
            (DBStudy.kind != "practice.answered") | ~practice_disputed(region_id))))

    async def report_totals(self, region_id: str) -> tuple[int, int]:
        rows = await self.db.execute(
            select(func.count(), func.sum(case((DBMessage.role == "assistant", 1), else_=0)))
            .join(DBNode, DBMessage.node_id == DBNode.id)
            .where(DBNode.region_id == region_id, DBNode.virtual.is_(False), DBMessage.status == "completed",
                   DBMessage.role.in_(("user", "assistant"))))
        count, answered = rows.one()
        return count, int(answered or 0)
