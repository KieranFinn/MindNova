"""区域的演化记录：只往后加，删掉区域时一起删。"""

import json

from sqlalchemy import delete, insert, select

from domain.datetime_utils import naive_utc
from domain.history import Step
from infra.db import DBStep
from infra.repositories.base import SQLiteRepository


class HistoryRepository(SQLiteRepository):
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

    async def list_by_region(self, region_id: str) -> list[Step]:
        result = await self.db.execute(
            select(DBStep.seq, DBStep.kind, DBStep.node_id, DBStep.data, DBStep.inferred, DBStep.created_at)
            .where(DBStep.region_id == region_id)
            .order_by(DBStep.seq)
        )
        return [
            Step(region_id, row.kind, row.created_at, row.node_id, json.loads(row.data), bool(row.inferred), row.seq)
            for row in result.all()
        ]

    async def delete_by_region(self, region_id: str) -> None:
        await self.db.execute(delete(DBStep).where(DBStep.region_id == region_id))
        await self._flush()
