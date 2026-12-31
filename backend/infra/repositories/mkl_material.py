"""按本人已答试题读取精确版本。一个不适用的案例不得使同一题的其他角度失效。"""

from sqlalchemy import select

from domain.evidence import content_revision
from domain.mkl_material import Reference, identify, text_reference
from infra.repositories.base import SQLiteRepository
from infra.repositories.practice import _read
from infra.schema import DBPractice

_BAD = (KeyError, ValueError, TypeError, AttributeError, ArithmeticError, RecursionError, IndexError)


class MaterialReader(SQLiteRepository):
    async def read(self, facts, messages):
        attempts = []
        for fact in facts:
            source = messages.get(fact.message_id)
            if (not source or fact.actor != "user" or source.node_id != fact.node_id
                    or content_revision(source.content) != fact.source_revision):
                continue
            if fact.kind == "practice.answered":
                attempts.append(fact)
        if not attempts:
            return [], False
        keys = list(dict.fromkeys(f.subject_id for f in attempts))
        decks = {}
        for row in await self.db.scalars(select(DBPractice).where(DBPractice.id.in_(keys[:18]),
                                    DBPractice.node_id==attempts[0].node_id,DBPractice.message_id.in_(messages))):
            try:
                decks[row.id] = _read(row)
            except _BAD:
                continue
        output = []
        for fact in attempts:
            row = decks.get(fact.subject_id)
            if not row or not (match := identify(row, fact)):
                continue
            q, choice = match
            item = row.items[q]
            result = text_reference(row,q,choice,fact)
            basis = item.get("basis","")
            if basis not in messages[row.message_id].content:
                basis = ""
            output.append(Reference(row.message_id, row.source_revision, item["topic"], basis, result, (fact.seq,)))
            if len(output) >= 100:
                return output, True
        return output, len(keys)>18
