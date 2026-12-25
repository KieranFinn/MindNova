"""知识卡和区域报告。"""

import json

from sqlalchemy import delete, func, select, update

from domain.analysis import BigBangReport, KnowledgeCard
from infra.db import DBKnowledgeCard, DBReport
from infra.repositories.base import SQLiteRepository


class KnowledgeRepository(SQLiteRepository):
    async def save(self, card: KnowledgeCard) -> None:
        self.db.add(DBKnowledgeCard(**card.__dict__))
        await self._flush()

    async def list_by_region(self, region_id: str) -> list[KnowledgeCard]:
        result = await self.db.execute(
            select(DBKnowledgeCard)
            .where(DBKnowledgeCard.region_id == region_id)
            .order_by(DBKnowledgeCard.created_at, DBKnowledgeCard.id)
        )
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
            for row in result.scalars().all()
        ]

    async def count_by_region(self, region_id: str) -> dict[str, int]:
        result = await self.db.execute(
            select(DBKnowledgeCard.node_id, func.count())
            .where(DBKnowledgeCard.region_id == region_id)
            .group_by(DBKnowledgeCard.node_id)
        )
        return {node_id: int(count) for node_id, count in result.all()}

    async def delete(self, card_id: str) -> None:
        await self.db.execute(delete(DBKnowledgeCard).where(DBKnowledgeCard.id == card_id))
        await self._flush()

    async def delete_by_nodes(self, node_ids: list[str]) -> None:
        if node_ids:
            await self.db.execute(delete(DBKnowledgeCard).where(DBKnowledgeCard.node_id.in_(node_ids)))
            await self._flush()

    async def delete_by_region(self, region_id: str) -> None:
        await self.db.execute(delete(DBKnowledgeCard).where(DBKnowledgeCard.region_id == region_id))
        await self._flush()


class ReportRepository(SQLiteRepository):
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
        result = await self.db.execute(
            select(DBReport)
            .where(DBReport.region_id == region_id)
            .order_by(DBReport.created_at.desc(), DBReport.id.desc())
            .limit(1)
        )
        row = result.scalar_one_or_none()
        return self._to_domain(row) if row else None

    async def list_by_region(self, region_id: str) -> list[BigBangReport]:
        result = await self.db.execute(
            select(DBReport).where(DBReport.region_id == region_id).order_by(DBReport.created_at, DBReport.id)
        )
        return [self._to_domain(row) for row in result.scalars().all()]

    async def mark_region_stale(self, region_id: str) -> None:
        await self.db.execute(update(DBReport).where(DBReport.region_id == region_id).values(stale=True))
        await self._flush()

    async def delete_by_region(self, region_id: str) -> None:
        await self.db.execute(delete(DBReport).where(DBReport.region_id == region_id))
        await self._flush()

    @staticmethod
    def _to_domain(row: DBReport) -> BigBangReport:
        return BigBangReport(row.id, row.region_id, json.loads(row.content), bool(row.stale), row.created_at)
