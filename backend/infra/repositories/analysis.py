"""历史卡片存档和区域报告。"""

import json

from sqlalchemy import delete, select, update

from domain.analysis import BigBangReport, KnowledgeCard
from infra.db import DBKnowledgeCard, DBReport
from infra.repositories.base import SQLiteRepository
from infra.repositories.bigbang import BigBangInputs, readable, unpack


class KnowledgeRepository(SQLiteRepository):
    """旧版存档只供历史回看和导出，随原节点或区域删除。"""

    async def list_by_region(self, region_id: str) -> list[KnowledgeCard]:
        scope = DBKnowledgeCard.region_id == region_id
        result = await self.db.execute(
            select(DBKnowledgeCard)
            .where(scope)
            .order_by(DBKnowledgeCard.created_at, DBKnowledgeCard.id)
        )
        rows = result.scalars().all()
        return [
            KnowledgeCard(
                id=row.id,
                region_id=row.region_id,
                node_id=row.node_id,
                source_message_id=row.source_message_id,
                content=row.content,
                normalized_content=row.normalized_content,
                created_at=row.created_at,
            )
            for row in rows
        ]


    async def delete_by_nodes(self, node_ids: list[str]) -> None:
        if node_ids:
            await self.db.execute(delete(DBKnowledgeCard).where(DBKnowledgeCard.node_id.in_(node_ids)))
            await self._flush()

    async def delete_by_region(self, region_id: str) -> None:
        await self.db.execute(delete(DBKnowledgeCard).where(DBKnowledgeCard.region_id == region_id))
        await self._flush()


class ReportRepository(BigBangInputs):
    _rows = select(DBReport.id, DBReport.content, DBReport.stale, DBReport.created_at)

    async def _read(self, region_id: str, query) -> list[BigBangReport]:
        rows = await self.db.execute(query.where(DBReport.region_id == region_id))
        reports = [BigBangReport(key, region_id, unpack(raw), bool(stale), at) for key, raw, stale, at in rows]
        return await readable(self.db, reports)

    async def report_by_id(self, region_id: str, report_id: str) -> BigBangReport | None:
        reports = await self._read(region_id, self._rows.where(DBReport.id == report_id))
        return reports[0] if reports else None

    async def save(self, report: BigBangReport) -> None:
        self.db.add(
            DBReport(
                id=report.id,
                region_id=report.region_id,
                content=json.dumps(report.content, ensure_ascii=False),
                stale=report.stale,
                created_at=report.created_at,
            )
        )
        await self._flush()

    async def latest(self, region_id: str) -> BigBangReport | None:
        newest = self._rows.order_by(DBReport.created_at.desc(), DBReport.id.desc()).limit(1)
        reports = await self._read(region_id, newest)
        return reports[0] if reports else None

    async def list_by_region(self, region_id: str) -> list[BigBangReport]:
        return await self._read(region_id, self._rows.order_by(DBReport.created_at, DBReport.id))

    async def mark_region_stale(self, region_id: str) -> None:
        await self.db.execute(update(DBReport).where(DBReport.region_id == region_id).values(stale=True))
        # 节点删除或移出后，清理这次派生内容；不改变区域步骤编号。
        hidden = [{"id": item.id, "content": json.dumps(item.content, ensure_ascii=False)}
                  for item in await self.list_by_region(region_id) if item.content.get("unavailable")]
        if hidden:
            await self.db.execute(update(DBReport), hidden)
        await self._flush()

    async def delete_by_region(self, region_id: str) -> None:
        await self.db.execute(delete(DBReport).where(DBReport.region_id == region_id))
        await self._flush()
