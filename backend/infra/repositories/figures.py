"""按回答读取 Studio 的生成记录。"""
import json

from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert

from domain.illustration_run import IllustrationRun, NoteConflict
from infra.db import DBIllustrationRun, DBMessage, DBStudioNote
from infra.repositories.base import SQLiteRepository
from infra.repositories.study import StudyRepository
from infra.repositories.practice import PracticeRepository


class FigureRepository(SQLiteRepository):
    async def save_run(self, run: IllustrationRun) -> None:
        self.db.add(DBIllustrationRun(**vars(run)))
        await self._flush()

    async def runs(self, node_id: str, key: str | None = None, message_id: str | None = None) -> list[IllustrationRun]:
        # 列表只读计量。页面正文单独按节点和结果编号读取，既不加载全部源码也不进入聊天上下文。
        table = DBIllustrationRun
        columns = [c for c in table.__table__.columns if key or c.name != "html"]
        query = select(*columns).join(DBMessage, DBMessage.id == table.message_id).where(
            table.variant == "studio", table.node_id == node_id, DBMessage.node_id == node_id, DBMessage.status == "completed")
        if key:
            query = query.where(table.id == key)
        if message_id:
            query = query.where(table.message_id == message_id)
        return [IllustrationRun(**row) for row in (await self.db.execute(query)).mappings()]

    async def notes(self, run_id: str) -> list[dict]:
        query = select(DBStudioNote.payload).where(DBStudioNote.run_id == run_id).order_by(DBStudioNote.seq.desc())
        return [json.loads(record) for record in await self.db.scalars(query)]

    async def remember(self, run: IllustrationRun, region: str, data: dict) -> None:
        if data["kind"] == "review":
            deck = await PracticeRepository(self.db).get(run.node_id, data["practiceId"])
            if not deck or deck.message_id != run.message_id or deck.source_revision != run.revision or not any(
                deck.items[index]["id"] == data["questionId"] and index not in deck.disputed
                for order, answers in zip(deck.orders, deck.rounds) for index in order[:len(answers)]
            ):
                raise NoteConflict("找不到这次作答，请重新打开练习。")
        payload = json.dumps(data, ensure_ascii=False, sort_keys=True, allow_nan=False)
        request = data["requestId"]
        stmt = insert(DBStudioNote).values(run_id=run.id, request_id=request, payload=payload)
        created = await self.db.execute(stmt.on_conflict_do_nothing(index_elements=["request_id"]))
        if created.rowcount:
            await StudyRepository(self.db).record(
                region_id=region, node_id=run.node_id, message_id=run.message_id, source_revision=run.revision,
                kind="studio." + data["kind"], subject_id=run.id, version=1, operation_id=request, evidence=data)
        else:
            existing = await self.db.scalar(select(DBStudioNote).where(DBStudioNote.request_id == request))
            if existing.run_id != run.id or existing.payload != payload:
                raise NoteConflict("这次记录的编号已使用。")
        await self.db.commit()
