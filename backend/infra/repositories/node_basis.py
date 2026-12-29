"""派生材料单独落库，不改消息、回放、用户草稿或已授权的模型记录。"""
import json
from dataclasses import asdict

from sqlalchemy import delete, select
from sqlalchemy.dialects.sqlite import insert

from domain.node_basis import Basis, Origin, branch_key
from domain.node_digest import clean
from domain.operation import fingerprint_of
from infra.node_basis_schema import DBBasis, DBBasisPoint, DBBranchNote, DBReview
from infra.repositories.base import SQLiteRepository


def _dump(value):
    return json.dumps(asdict(value), ensure_ascii=False, separators=(",", ":"))


async def delete_basis(db, node_ids):
    for table in (DBReview, DBBranchNote, DBBasisPoint, DBBasis):
        await db.execute(delete(table).where(table.node_id.in_(node_ids)).execution_options(synchronize_session=False))


class BasisRepository(SQLiteRepository):
    async def read(self, node_id: str) -> tuple[Basis | None, Origin | None]:
        row = (await self.db.execute(select(DBBasis.data, DBBasis.origin).where(DBBasis.node_id == node_id))).first()
        if not row:
            return None, None
        try:
            source = Origin(**json.loads(row.origin)) if row.origin else None
            basis = Basis.decode(json.loads(row.data)) if row.data else None
            return basis, source
        except (ValueError, TypeError, KeyError, RecursionError, AttributeError):
            return None, None

    async def at(self, node_id: str, seq: int) -> Basis | None:
        point = DBBasisPoint
        row = await self.db.scalar(select(point).where(point.node_id == node_id, point.seq <= seq)
                                   .order_by(point.seq.desc()).limit(1))
        if row is None:
            return None
        parts = await self.db.scalars(select(point.refs).where(
            point.node_id == node_id, point.seq.between(row.start, row.seq)).order_by(point.seq))
        try:
            refs = [stamp for raw in parts for stamp in json.loads(raw)]
            data = json.loads(row.data)
            if (fingerprint_of({"refs":refs}) != row.proof or data["seq"] != row.seq
                    or data["message"] != row.message_id):
                return None
            return Basis.decode({**data, "references":refs})
        except (ValueError, TypeError, KeyError, RecursionError, AttributeError):
            return None

    async def _archive(self, node_id: str, basis: Basis):
        point = DBBasisPoint
        data = asdict(basis)
        refs = data.pop("references")
        last = (await self.db.execute(select(point.start, point.proof).where(
            point.node_id == node_id).order_by(point.seq.desc()).limit(1))).first()
        # 切题、资料排除、历史数据升级均可重新起算。只在完整前缀一致时复用。
        extend = last and last.proof == fingerprint_of({"refs":refs[:-1]})
        stmt = insert(point).values(node_id=node_id, seq=basis.seq, message_id=basis.message,
                                    data=json.dumps(data, ensure_ascii=False, separators=(",", ":")),
                                    start=last.start if extend else basis.seq,
                                    refs=json.dumps(refs[-1:] if extend else refs), proof=fingerprint_of({"refs":refs}))
        await self.db.execute(stmt.on_conflict_do_nothing())

    async def remember(self, node, message, revision, selection, receiver, background):
        key = branch_key(node, message, revision, selection)
        statement = insert(DBBranchNote).values(key=key, node_id=node.id, message_id=message, receiver=receiver,
                                                 background=clean(background, 100))
        await self.db.execute(statement.on_conflict_do_update(
            index_elements=["key"], set_={"receiver": receiver, "background": background}))
        await self.db.commit()

    async def inherit(self, node, parent, message, revision, selection, note=None):
        # 仅复制客观背景和精确选区。即使父节点之后重新预测，也不再读取它的笔记。
        key = branch_key(parent, message, revision, selection)
        if not selection:
            stored = await self.db.get(DBBranchNote, key)
            note = (stored.receiver, stored.background) if stored else None
        receiver, background = note or ("", "")
        origin = Origin(parent.id, message, revision, selection, background, receiver, key)
        self.db.add(DBBasis(node_id=node.id, origin=_dump(origin)))
        await self._flush()

    async def advance(self, node_id: str, basis: Basis) -> bool:
        previous, _ = await self.read(node_id)
        data = _dump(basis)
        stmt = insert(DBBasis).values(node_id=node_id, seq=basis.seq, data=data)
        result = await self.db.execute(stmt.on_conflict_do_update(
            index_elements=["node_id"], set_={"seq": basis.seq, "data": data}, where=DBBasis.seq < basis.seq))
        if result.rowcount != 1:
            return False
        if previous:
            await self._archive(node_id, previous)
        return True

    async def defer(self, node_id, message_id, seq, identity, plan):
        stmt = insert(DBReview).values(node_id=node_id, message_id=message_id, seq=seq, stamp=identity,
                                       plan=json.dumps(plan, separators=(",", ":")))
        await self.db.execute(stmt.on_conflict_do_nothing())

    async def pending(self, node_id: str):
        row = await self.db.scalar(select(DBReview).where(DBReview.node_id == node_id).order_by(DBReview.seq).limit(1))
        if row:
            return row.message_id, row.stamp, json.loads(row.plan)
        return None

    async def finish(self, node_id: str, message_id: str):
        await self.db.execute(delete(DBReview).where(DBReview.node_id == node_id, DBReview.message_id == message_id))
