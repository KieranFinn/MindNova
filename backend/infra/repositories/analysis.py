"""知识卡和区域报告。"""

import json

from sqlalchemy import delete, func, select, update

from domain.analysis import BigBangReport, KnowledgeCard
from domain.node import Node
from infra.db import DBKnowledgeCard, DBReport
from infra.repositories.base import SQLiteRepository
from infra.schema import DBCardEdition
from infra.repositories.cards import CardRepository
from infra.repositories.bigbang import BigBangInputs, readable, unpack


class KnowledgeRepository(SQLiteRepository):
    @property
    def context_cards(self) -> CardRepository:
        return CardRepository(self.db)

    async def save(self, card: KnowledgeCard) -> None:
        self.db.add(DBKnowledgeCard(**{k: v for k, v in vars(card).items() if k not in {"version", "locked"}}))
        await self._flush()
        await CardRepository(self.db).register(card)

    async def list_visible(self, path: list[Node]) -> list[KnowledgeCard]:
        cards = await self.list_by_region(path[-1].region_id, nodes=[item.id for item in path])
        return await self.context_cards.at_branch(path, cards)

    async def list_by_region(self, region_id: str, *, nodes: list[str] | None = None) -> list[KnowledgeCard]:
        scope = DBKnowledgeCard.region_id == region_id
        if nodes is not None:
            scope = scope & DBKnowledgeCard.node_id.in_(nodes)
        result = await self.db.execute(
            select(DBKnowledgeCard)
            .where(scope)
            .order_by(DBKnowledgeCard.created_at, DBKnowledgeCard.id)
        )
        rows = result.scalars().all()
        if not rows:
            return []
        editions = (await self.db.execute(
            select(DBCardEdition.card_id, DBCardEdition.version, DBCardEdition.locked)
            .join(DBKnowledgeCard, DBKnowledgeCard.id == DBCardEdition.card_id)
            .where(scope).order_by(DBCardEdition.version)
        )).all()
        meta = {item[0]: (item[1], bool(item[2])) for item in editions}
        return [
            KnowledgeCard(
                id=row.id,
                region_id=row.region_id,
                node_id=row.node_id,
                source_message_id=row.source_message_id,
                content=row.content,
                normalized_content=row.normalized_content,
                created_at=row.created_at,
                version=meta.get(row.id, (1, False))[0], locked=meta.get(row.id, (1, False))[1],
            )
            for row in rows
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
