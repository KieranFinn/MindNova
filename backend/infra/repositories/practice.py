"""题目只在创建及追加时写入。保存进度与学习事实共享同一事务，旧六题读取不触发写入。"""
import json

from sqlalchemy import select, update

from domain.practice import Entry, Practice, checked_items, legacy_progress
from domain.practice_queue import validate
from infra.repositories.base import SQLiteRepository
from infra.schema import DBPractice as Row


def _dump(value: list | dict) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _progress(row: Practice) -> str:
    return _dump({"v": 2, "rounds": row.rounds, "orders": row.orders, "helps": row.helps, "legacy": row.legacy,
                  "receipt": row.receipt, "disputed": row.disputed, "additions": row.additions,
                  "suppliedAt": row.supplied_at, "advice": row.advice})


def _read(row: Row) -> Practice:
    try:
        if not isinstance(row.items, str) or len(row.items) > 256*1024 or not isinstance(row.rounds, str) or len(row.rounds) > 128*1024:
            raise ValueError
        progress = json.loads(row.rounds)
        old = isinstance(progress, list)
        if not old and (not isinstance(progress, dict) or progress.get("v") != 2):
            raise ValueError
        items = checked_items(json.loads(row.items), row.id, legacy=old or progress["legacy"])
        if old:
            orders, helps = legacy_progress(items, progress)
            progress = {"rounds": progress, "orders": orders, "helps": helps, "legacy": True}
        result = Practice(row.id, row.node_id, row.message_id, row.source_revision, row.number, row.title, row.revision,
                          items, progress["rounds"], row.cursor, progress["orders"], progress["helps"], progress["legacy"],
                          progress.get("disputed", []), progress.get("additions", 0), progress.get("receipt", ""),
                          progress.get("suppliedAt", 0), progress.get("advice", []))
        validate(result)
        return result
    except (ValueError, TypeError, KeyError, IndexError, RecursionError) as error:
        raise ValueError("这组练习的数据不完整，其他对话仍可使用。") from error


class PracticeRepository(SQLiteRepository):
    async def entries(self, node_id: str) -> list[Entry]:
        query = (select(Row.id, Row.node_id, Row.message_id, Row.source_revision, Row.number, Row.title, Row.revision)
                 .where(Row.node_id == node_id).order_by(Row.number.desc()))
        return [Entry(*row) for row in await self.db.execute(query)]

    async def get(self, node_id: str, key: str) -> Practice | None:
        query = select(Row).where(Row.id == key, Row.node_id == node_id).execution_options(populate_existing=True)
        row = await self.db.scalar(query)
        return _read(row) if row else None

    async def recent(self, node_id: str, message_id: str, revision: str, limit: int = 3,
                     *, at: int | None = None) -> list[Practice]:
        query = (select(Row).where(Row.node_id == node_id, Row.message_id == message_id, Row.source_revision == revision)
                 .order_by(Row.number.desc()).limit(limit).execution_options(populate_existing=True))
        if at is not None:
            query = query.where(Row.number <= at)
        return [_read(row) for row in await self.db.scalars(query)]

    async def insert(self, practice: Practice) -> None:
        validate(practice)
        self.db.add(Row(id=practice.id, node_id=practice.node_id, message_id=practice.message_id,
                        source_revision=practice.source_revision, number=practice.number, title=practice.title,
                        revision=practice.revision, items=_dump(practice.items), rounds=_progress(practice),
                        cursor=practice.cursor))
        await self._flush()

    async def advance(self, practice: Practice, updated: Practice, *, append: bool = False) -> bool:
        validate(updated)
        values = dict(revision=updated.revision, rounds=_progress(updated), cursor=updated.cursor)
        if append:
            values["items"] = _dump(updated.items)
        # 同节点写锁在读取前取得。常规尝试不改题库，追加不改题目修订号。
        result = await self.db.execute(
            update(Row).where(Row.id == practice.id, Row.node_id == practice.node_id, Row.revision == practice.revision)
            .values(**values)
        )
        return result.rowcount == 1
