"""融合的记录，以及它占着哪些节点。"""

import json
from dataclasses import asdict
from datetime import datetime

from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError

from domain.merge import Merge, Quote, Section
from domain.ports import RepositoryIntegrityError
from infra.db import DBMerge, DBMergeMember
from infra.repositories.base import SQLiteRepository


class MergeRepository(SQLiteRepository):
    async def save(self, merge: Merge) -> None:
        self.db.add(DBMerge(
            id=merge.id, region_id=merge.region_id, result_id=merge.result_id, question=merge.question,
            content=_dump(merge), created_at=merge.created_at, dissolved_at=merge.dissolved_at,
        ))
        await self._flush()
        roles = [*((node_id, "source") for node_id in merge.source_ids), (merge.result_id, "result")]
        try:
            await self.db.execute(insert(DBMergeMember), [
                {"node_id": node_id, "merge_id": merge.id, "region_id": merge.region_id, "role": role} for node_id, role in roles
            ])
        except IntegrityError as error:
            raise RepositoryIntegrityError(str(error)) from error

    async def get(self, merge_id: str) -> Merge | None:
        row = await self.db.get(DBMerge, merge_id, populate_existing=True)
        return _load(row) if row else None

    async def by_results(self, node_ids: list[str]) -> dict[str, Merge]:
        rows = await self.db.execute(select(DBMerge).where(DBMerge.result_id.in_(node_ids)))
        return {row.result_id: _load(row) for row in rows.scalars().all()}

    async def busy(self, node_ids: list[str]) -> set[str]:
        rows = await self.db.execute(select(DBMergeMember.node_id).where(DBMergeMember.node_id.in_(node_ids)))
        return set(rows.scalars().all())

    async def dissolve(self, merge_id: str, at: datetime) -> None:
        await self.db.execute(update(DBMerge).where(DBMerge.id == merge_id).values(dissolved_at=at))
        await self.db.execute(delete(DBMergeMember).where(DBMergeMember.merge_id == merge_id))
        await self._flush()


def _dump(merge: Merge) -> str:
    return json.dumps({
        "sources": merge.source_ids,
        "sections": [asdict(section) for section in merge.sections],
        "disputes": [asdict(section) for section in merge.disputes],
        "quotes": {key: [asdict(quote) for quote in quotes] for key, quotes in merge.quotes.items()},
    }, ensure_ascii=False)


def _load(row: DBMerge) -> Merge:
    content = json.loads(row.content)

    def sections(key: str) -> tuple[Section, ...]:
        return tuple(Section(item["text"], tuple(item["cites"])) for item in content[key])

    return Merge(
        id=row.id, region_id=row.region_id, source_ids=tuple(content["sources"]), result_id=row.result_id,
        question=row.question, sections=sections("sections"), disputes=sections("disputes"),
        quotes={key: tuple(Quote(**quote) for quote in quotes) for key, quotes in content["quotes"].items()},
        created_at=row.created_at, dissolved_at=row.dissolved_at,
    )
