"""图示与回答共用事务。结构与现场只写主表，按回答锚点定位。"""

import json
from collections import defaultdict

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from domain.evidence import content_revision
from domain.experiment import checkpoint
from domain.figure_blocks import LAST_ANSWER_SLOT, MAX_BYTES, MAX_FIGURES
from domain.figure_specs import MAX_SPEC_BYTES, parse_body
from domain.figures import Action, Anchor, Figure, valid_state
from domain.lesson import align_lesson
from domain.ports import RepositoryIntegrityError
from infra.db import DBFigure, DBFigureEdit, DBFigureAnchor, DBMessage, DBNode
from infra.repositories.study import StudyRepository
from infra.repositories.base import SQLiteRepository


def _dump(obj: dict) -> str:
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def _state(spec: dict, text: str) -> dict:
    if not isinstance(text, str) or len(text) > MAX_BYTES:
        raise ValueError("图示现场读取失败")
    return valid_state(spec, align_lesson(spec, json.loads(text)))


def _decode(row: DBFigure, group: list[Anchor]) -> Figure | None:
    """外部恢复的备份可能只有部分记录。坏图不影响同段对话的其他图，也不进入模型提示。"""
    if (not isinstance(row.spec, str) or len(row.spec) > MAX_SPEC_BYTES
            or type(row.revision) is not int or type(row.version) is not int
            or not 1 <= row.version <= row.revision <= 2**53 - 1):
        return None
    anchors = tuple(sorted(group, key=lambda item: item.version))
    if not anchors or anchors[0].version != 1:
        return None
    spec = parse_body(row.spec)
    if not spec:
        return None
    try:
        state = _state(spec, row.state)
    except (ValueError, RecursionError):
        return None
    return Figure(row.id, row.node_id, row.revision, row.version, spec, state, anchors)


async def delete_figures(db: AsyncSession, node_ids: list[str]) -> None:
    keys = select(DBFigure.id).where(DBFigure.node_id.in_(node_ids))
    for table in (DBFigureEdit, DBFigureAnchor):
        await db.execute(delete(table).where(table.figure_id.in_(keys)).execution_options(synchronize_session=False))
    await db.execute(delete(DBFigure).where(DBFigure.node_id.in_(node_ids)))


class FigureRepository(SQLiteRepository):
    async def answer_slots(self, node_id: str, message_id: str) -> dict[int, str]:
        """仅查这条回答已占用的槽，不为新增一张图反序列化整个节点的历史。"""
        v = DBFigureAnchor
        query = (
            select(v.slot, v.figure_id).join(DBFigure, DBFigure.id == v.figure_id)
            .where(DBFigure.node_id == node_id, v.message_id == message_id, v.slot.between(0, LAST_ANSWER_SLOT))
        )
        return {slot: key for slot, key in await self.db.execute(query)}

    async def get(self, node_id: str, key: str) -> Figure | None:
        return next(iter(await self._read(node_id, key)), None)

    async def list_for(self, node_id: str) -> list[Figure]:
        return await self._read(node_id, None)

    async def _read(self, node_id: str, key: str | None) -> list[Figure]:
        conditions = [DBFigure.node_id == node_id]
        if key is not None:
            conditions.append(DBFigure.id == key)
        v = DBFigureAnchor
        query = (
            select(DBFigure)
            .where(*conditions).execution_options(populate_existing=True)
        )
        headers = {row.id: row for row in await self.db.scalars(query)}
        if not headers:
            return []
        query = (
            select(v.figure_id, v.message_id, v.slot, v.version)
            .join(DBFigure, DBFigure.id == v.figure_id)
            .join(DBMessage, DBMessage.id == v.message_id)
            .where(*conditions, DBMessage.node_id == node_id, DBMessage.role == "assistant",
                   DBMessage.status == "completed", v.message_id.is_not(None),
                   # 主图从 16 开始，其他视角占用独立槽位。旧正文图可继续读取，追问只准改已有图的参数。
                   ((v.version == 1) & (v.source == "initial") & v.slot.between(0, LAST_ANSWER_SLOT))
                   | ((v.version > 1) & (v.source == "patch") & v.slot.between(0, MAX_FIGURES - 1)))
            .order_by(DBMessage.seq, v.slot)
        )
        anchors = defaultdict(list)
        for figure_id, message_id, slot, version in await self.db.execute(query):
            header = headers.get(figure_id)
            if (header and type(slot) is int and type(version) is int and type(header.version) is int
                    and version <= header.version):
                anchors[figure_id].append(Anchor(message_id, slot, version))
        return [result for figure_id, group in anchors.items() if (result := _decode(headers[figure_id], group))]

    async def fingerprint(self, key: str, request_id: str) -> str | None:
        return await self.db.scalar(select(DBFigureEdit.fingerprint).where(
            DBFigureEdit.figure_id == key, DBFigureEdit.request_id == request_id,
        ))

    def _link(self, figure: Figure, source: str) -> None:
        anchor = figure.anchors[-1]
        if anchor.version != figure.version:
            raise ValueError("图示缺少对应回答")
        self.db.add(DBFigureAnchor(
            figure_id=figure.id, version=anchor.version, source=source,
            message_id=anchor.message_id, slot=anchor.slot,
        ))

    async def insert(self, figure: Figure) -> None:
        self.db.add(DBFigure(
            id=figure.id, node_id=figure.node_id, revision=figure.revision, version=figure.version,
            spec=_dump(figure.spec), state=_dump(figure.state),
        ))
        self._link(figure, "initial")
        await self._flush()
        await self._record(figure, None, "initial", f"initial:{figure.id}")

    async def _record(self, figure: Figure, previous: dict | None, source: str, request_id: str) -> None:
        entry = checkpoint(figure, previous, source)
        if not entry or not figure.anchors:
            return
        anchor = figure.anchors[-1].message_id
        row = (await self.db.execute(select(DBNode.region_id, DBMessage.content)
               .join(DBMessage, DBMessage.node_id == DBNode.id)
               .where(DBNode.id == figure.node_id, DBMessage.id == anchor, DBMessage.status == "completed"))).first()
        if row:
            kind, actor, evidence = entry
            await StudyRepository(self.db).record(
                region_id=row[0], node_id=figure.node_id, message_id=anchor, source_revision=content_revision(row[1]),
                kind=kind, actor=actor, subject_id=figure.id, version=figure.version,
                operation_id=request_id, evidence=evidence)

    async def update(
        self, figure: Figure, source: Action, request: tuple[str, str] | None = None,
    ) -> None:
        # 先用修订号抢占本次写入，同一事务内写入结构、现场、锚点和回执。
        values = dict(revision=figure.revision, version=figure.version, state=_dump(figure.state))
        if source in ("lesson", "repair"):
            values["spec"] = _dump(figure.spec)
        prior = None
        if source == "draft" and figure.kind == "scene":
            previous = await self.db.scalar(select(DBFigure.state).where(DBFigure.id == figure.id))
            prior = json.loads(previous) if previous else {}
        changed = await self.db.execute(
            update(DBFigure)
            .where(DBFigure.id == figure.id, DBFigure.node_id == figure.node_id,
                   DBFigure.revision == figure.revision - 1, DBFigure.version == figure.version - int(source != "draft"))
            .values(**values)
        )
        if changed.rowcount != 1:
            raise RepositoryIntegrityError("图示已被修改")
        if source == "patch":
            self._link(figure, source)
        if request:
            self.db.add(DBFigureEdit(figure_id=figure.id, request_id=request[0], fingerprint=request[1]))
        await self._flush()
        await self._record(figure, prior, source, request[0] if request else f"{figure.id}:{figure.revision}")
