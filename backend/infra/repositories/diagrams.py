"""图示只持久化受限数据与原文位置，不接受网页或可执行内容。"""

import json

from sqlalchemy import select

from domain.datetime_utils import naive_utc
from domain.diagrams import MAX_CHARS, MAX_MESSAGES, MAX_SOURCE, Diagram, validate_spec
from domain.semantic import EvidenceRef
from infra.db import DBDiagram
from infra.repositories.base import SQLiteRepository


def _read(row: DBDiagram) -> Diagram:
    try:
        if row.schema_version != 1:
            raise ValueError()
        refs = tuple(EvidenceRef(**values) for values in json.loads(row.source_refs))
        if not 1 <= len(refs) <= MAX_MESSAGES or len({ref.message_id for ref in refs}) != len(refs):
            raise ValueError()
        if any(ref.node_id != row.node_id or type(ref.start) is not int or type(ref.end) is not int
               or ref.start < 0 or not 0 < ref.end - ref.start <= MAX_SOURCE or not isinstance(ref.message_id, str)
               or not isinstance(ref.revision, str) for ref in refs):
            raise ValueError()
        if sum(ref.end - ref.start for ref in refs) > MAX_CHARS:
            raise ValueError()
        spec = validate_spec(json.loads(row.spec), row.template, {f"m{i + 1}" for i in range(len(refs))})
        return Diagram(row.id, row.region_id, row.node_id, spec, refs, row.created_at)
    except (TypeError, ValueError, RecursionError):
        raise ValueError("这张图示的格式异常或版本太新，无法显示") from None


class DiagramRepository(SQLiteRepository):
    async def save(self, diagram: Diagram) -> None:
        self.db.add(DBDiagram(
            id=diagram.id, region_id=diagram.region_id, node_id=diagram.node_id,
            schema_version=diagram.spec["version"], template=diagram.spec["type"],
            spec=json.dumps(diagram.spec, ensure_ascii=False),
            source_refs=json.dumps([vars(item) for item in diagram.refs]),
            created_at=naive_utc(diagram.created_at),
        ))
        await self._flush()

    async def get(self, key: str) -> Diagram | None:
        row = await self.db.get(DBDiagram, key)
        return _read(row) if row else None

    async def list_by_node(self, node_id: str) -> list[Diagram]:
        rows = await self.db.scalars(select(DBDiagram).where(DBDiagram.node_id == node_id)
                                     .order_by(DBDiagram.created_at.desc(), DBDiagram.id))
        return [_read(row) for row in rows]
