"""区域的演化记录：只往后加，删掉区域时一起删。"""

import json

from sqlalchemy import delete, insert, select

from domain.datetime_utils import naive_utc
from domain.history import Step
from domain.semantic import outline
from infra.db import DBSemanticRelation as Edge
from infra.db import DBDiagram, DBStep, DBGraphView, DBKnowledgeCard
from infra.schema import DBCardEdition, DBStudy
from infra.inspiration_schema import DBInsightTrace
from infra.repositories.inspiration import numbers
from infra.repositories.graph_views import GraphViewRepository
from infra.repositories.base import SQLiteRepository


class HistoryRepository(SQLiteRepository):
    async def started(self, region_id: str) -> bool:
        query = select(DBStep.seq).where(DBStep.region_id == region_id, DBStep.kind == "start").limit(1)
        return await self.db.scalar(query) is not None

    async def diagram_outlines(self, region_id: str) -> list:
        rows = await self.db.execute(
            select(DBDiagram.id, DBDiagram.node_id, DBDiagram.template, DBDiagram.created_at)
            .where(DBDiagram.region_id == region_id).order_by(DBDiagram.created_at)
        )
        return [tuple(row) for row in rows]

    async def views(self, region_id: str) -> list:
        names = await self.db.scalars(select(DBGraphView.view).where(DBGraphView.region_id == region_id))
        repo = GraphViewRepository(self.db)
        return [await repo.get(region_id, name) for name in names]

    async def relation_outlines(self, region_id: str) -> list[dict[str, object]]:
        rows = await self.db.execute(
            select(Edge.id, Edge.from_id, Edge.to_id, Edge.kind, Edge.status, Edge.version)
            .where(Edge.region_id == region_id).order_by(Edge.id)
        )
        return [outline(*row) for row in rows]

    async def append(self, steps: list[Step]) -> None:
        # 按顺序逐行插入，序号和先后一致
        rows = [
            {
                "region_id": step.region_id,
                "kind": step.kind,
                "node_id": step.node_id,
                "data": json.dumps(step.data, ensure_ascii=False),
                "inferred": step.inferred,
                "created_at": naive_utc(step.at),
            }
            for step in steps
        ]
        if rows:
            await self.db.execute(insert(DBStep), rows)

    async def original_cards(self, region_id: str) -> dict[str, str]:
        query = (select(DBCardEdition.card_id, DBCardEdition.content)
                 .join(DBKnowledgeCard, DBCardEdition.card_id == DBKnowledgeCard.id)
                 .where(DBKnowledgeCard.region_id == region_id, DBCardEdition.version == 1))
        return {k: v for k, v in await self.db.execute(query)}

    async def structural(self, region_id: str) -> list[Step]:
        return await self._read(region_id, structural=True)

    async def list_by_region(self, region_id: str) -> list[Step]:
        return await self._read(region_id, structural=False)

    async def _read(self, region_id: str, *, structural: bool) -> list[Step]:
        query = (
            select(DBStep.seq, DBStep.kind, DBStep.node_id, DBStep.data, DBStep.inferred, DBStep.created_at)
            .where(DBStep.region_id == region_id)
            .order_by(DBStep.seq)
        )
        if structural:
            query = query.where(DBStep.kind.notin_(("study", "sent")))
        result = await self.db.execute(query)
        known = {} if structural else {seq: (name, label, hint) for seq, name, label, hint in await self.db.execute(
            select(DBStudy.seq, DBStudy.kind, DBStudy.label, DBStudy.hint).where(DBStudy.region_id == region_id))}
        origins = {} if structural else {log.completed_seq: log for log in await self.db.scalars(
            select(DBInsightTrace).where(DBInsightTrace.region_id == region_id, DBInsightTrace.answer_id.is_not(None)))}
        steps = []
        for row in result:
            kind = row.kind
            try:
                data = json.loads(row.data)
                if not isinstance(data, dict):
                    raise ValueError
            except (TypeError, ValueError, RecursionError):
                data, kind = {}, "unavailable"
            if kind == "ask" and (log := origins.get(row.seq)):
                refs = numbers(log.refs)
                if (log.node_id == row.node_id and log.asked_id == data.get("question")
                        and log.answer_id == data.get("answer") and data.get("status") == "completed"
                        and refs and all(s in known and s <= log.through < row.seq for s in refs)):
                    data["inspiration"] = {"refs": list(refs), "edited": bool(log.edited)}
            if kind == "study":
                activity, label, hint = known.get(row.seq, ("unavailable", "这一刻的材料不可用", ""))
                data = {"activity": activity, "label": label, "hint": hint}
            steps.append(Step(region_id, kind, row.created_at, row.node_id, data, bool(row.inferred), row.seq))
        return steps

    async def delete_by_region(self, region_id: str) -> None:
        await self.db.execute(delete(DBStep).where(DBStep.region_id == region_id))
        await self._flush()
