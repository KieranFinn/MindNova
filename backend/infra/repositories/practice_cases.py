"""练习和图之间的多对多连接。状态、错误定位和案例与原图分开持久化。"""
import json

from sqlalchemy import select, update

from domain.practice import Practice
from domain.practice_case import Case
from infra.repositories.base import SQLiteRepository
from infra.db import DBFigure
from infra.mkl_schema import DBCaseSource as Reference
from infra.schema import DBPractice, DBPracticeCase as Row


def _dump(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


class CaseRepository(SQLiteRepository):
    async def cases(self, practice: Practice, key: str | None = None, *, questions: set[int] | None = None) -> list[Case]:
        query = select(Row, Reference).outerjoin(Reference, Reference.case_id == Row.id).where(Row.practice_id == practice.id, Row.node_id == practice.node_id,
                                  Row.message_id == practice.message_id)
        if key:
            query = query.where(Row.id == key)
        if questions is not None:
            query = query.where(Row.question.in_(questions))
        rows = await self.db.execute(query.order_by(Row.priority).execution_options(populate_existing=True))
        cases = []
        for row, ref in rows:
            try:
                if type(row.question) is not int or not 0 <= row.question < len(practice.items):
                    continue
                item = practice.items[row.question]
                if ref and (ref.mel != 1 or ref.mgl != 1 or ref.player != 1 or ref.case_version != 1 or ref.framework != row.framework
                            or ref.source_revision != practice.source_revision or ref.question_id != item["id"]
                            or ref.question_version != item["version"]):
                    continue
                if len(row.walk) > 131072 or len(row.targets) > 512 or len(row.state) > 16384:
                    continue
                cases.append(Case(row.id, row.node_id, row.message_id, row.practice_id, row.question, row.figure_id,
                                  row.framework, json.loads(row.walk), json.loads(row.targets), row.priority,
                                  json.loads(row.state), row.revision, row.from_case, item["id"]))
            except (TypeError, ValueError, RecursionError):
                continue
        return cases

    async def attach(self, rows: list[Case]) -> None:
        if not rows:
            return
        # 恢复同一图形结构后可能再次审图。保留之前的讲解与进度，避免主键碰撞导致整次生成回滚。
        practice_ids = {case.practice_id for case in rows}
        query = select(Row.practice_id, Row.question, Row.figure_id, Row.framework).where(Row.practice_id.in_(practice_ids))
        existing = {tuple(key) for key in await self.db.execute(query)}
        # 在题目和图形版本都落库后取精确版本。旧资料没有锚点时不补造生成时间和版号。
        versions = dict((await self.db.execute(select(DBFigure.id, DBFigure.version).where(
            DBFigure.id.in_({c.figure_id for c in rows})))).all())
        sources = dict((await self.db.execute(select(DBPractice.id, DBPractice.source_revision).where(
            DBPractice.id.in_(practice_ids)))).all())
        accepted: set[str] = set()
        for case in rows:
            key = (case.practice_id, case.question, case.figure_id, case.framework)
            if key in existing or case.from_case and case.from_case not in accepted:
                continue
            data = vars(case).copy()
            data.pop("question_id")
            self.db.add(Row(**{**data, "walk": _dump(case.walk), "targets": _dump(case.targets),
                               "state": _dump(case.state)}))
            if case.question_id and case.figure_id in versions and case.practice_id in sources:
                self.db.add(Reference(case_id=case.id, question_id=case.question_id, question_version=1,
                                      source_revision=sources[case.practice_id], case_version=1,
                                      figure_version=versions[case.figure_id], framework=case.framework,
                                      mel=1, mgl=1, player=1))
            existing.add(key)
            accepted.add(case.id)
        if accepted:
            await self._flush()

    async def save_state(self, row: Case, state: dict) -> bool:
        result = await self.db.execute(
            update(Row).where(Row.id == row.id, Row.node_id == row.node_id, Row.revision == row.revision)
            .values(state=_dump(state), revision=row.revision + 1)
        )
        return result.rowcount == 1
