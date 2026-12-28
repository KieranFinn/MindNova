"""正式单元沿用 card_editions 的正文版本和 region_steps 顺序。查询只在已核实可见的分支内进行。"""
from sqlalchemy import func, select, tuple_
from sqlalchemy.orm import aliased

from domain.analysis import KnowledgeCard
from domain.cards import Edition
from domain.evidence import content_revision
from domain.mkl import Relation, SourceVersion, SCHEMA
from domain.node import Node
from infra.db import DBMessage, DBStep
from infra.mkl_schema import DBUnitSource as Source, DBUnitRelation as Link
from infra.repositories.base import SQLiteRepository
from infra.repositories.mkl_material import MaterialReader
from infra.schema import DBCardEdition as Version, DBMaintenance as Job, DBStudyPolicy


class UnitRepository(SQLiteRepository):
    async def local_pending(self, region_id: str, node_id: str) -> bool:
        return bool(await self.db.scalar(select(Job.key).join(DBStudyPolicy, DBStudyPolicy.region_id==Job.region_id)
            .where(Job.region_id==region_id,Job.node_id==node_id,DBStudyPolicy.suggest_cards==1,
                   Job.kind=="card.local",Job.state.in_(("pending","working"))).limit(1)))

    async def limits(self, path: list[Node]) -> dict[str,int]:
        current = path[-1]
        branch = dict((await self.db.execute(select(DBStep.node_id, func.min(DBStep.seq)).where(
            DBStep.region_id == current.region_id, DBStep.node_id.in_([n.id for n in path]),
            DBStep.kind.in_(("branch","merge","extend")), DBStep.inferred.is_(False)
        ).group_by(DBStep.node_id))).all())
        limits = {current.id:2**63 - 1}
        for node in reversed(path):
            threshold = min(limits.get(node.id,0), branch.get(node.id,0))
            for link in node.sources:
                if link.through:
                    limits[link.source_id] = max(limits.get(link.source_id,0), threshold)
        return limits

    async def _track(self, card: KnowledgeCard, edition: Edition | None = None) -> None:
        body = await self.db.scalar(select(DBMessage.content).where(
            DBMessage.id == card.source_message_id, DBMessage.node_id == card.node_id,
            DBMessage.role == "assistant", DBMessage.status == "completed"))
        if not body:
            return
        version = edition.version if edition else card.version
        base = version
        if edition:
            past = card.version if edition.origin == "protect" else edition.restored_from
            if past:
                prior = await self.db.get(Source,(card.id,past))
                base = prior.content_version if prior else past
        self.db.add(Source(card_id=card.id, version=version, language=SCHEMA, message_id=card.source_message_id,
                           source_revision=content_revision(body), content_version=base))

    async def unit_versions(self, cards: list[KnowledgeCard]) -> dict[str,SourceVersion]:
        keys = {c.id:c.version for c in cards}
        sources = {}
        previous = aliased(Version)
        # 批量只读可见版本和它的前一版。上游分支之后才写的正文不会被带到下游。
        query = (select(Version, Source, previous.content)
                 .outerjoin(Source, (Version.card_id==Source.card_id) & (Version.version==Source.version))
                 .outerjoin(previous,(Version.card_id==previous.card_id) & (previous.version==Version.version-1)))
        wanted = list(keys.items())
        for start in range(0,len(wanted),400):
            subset = query.where(tuple_(Version.card_id,Version.version).in_(wanted[start:start+400]))
            for v, ref, before in await self.db.execute(subset):
                sources[v.card_id] = SourceVersion(v.origin, ref.content_version if ref else v.version, v.seq,
                                                   ref.language if ref else SCHEMA, ref.source_revision if ref else None,
                                                   before)
        return sources

    async def unit_edges(self, region_id: str, keys: list[str]) -> list[Relation]:
        rows = await self.db.scalars(select(Link).where(
            Link.region_id==region_id, Link.source_card.in_(keys), Link.target_card.in_(keys),
            Link.language==SCHEMA).order_by(Link.seq.desc()))
        return [Relation(r.source_card,r.source_unit,r.source_version,r.target_card,r.target_unit,
                         r.target_version,r.relation,r.origin,r.removed,r.seq) for r in rows]

    async def save_edge(self, region_id: str, node_id: str, row: Relation) -> None:
        self.db.add(Link(**vars(row),region_id=region_id,node_id=node_id,language=SCHEMA))
        await self._flush()

    async def unit_material(self, facts, messages):
        return await MaterialReader(self.db).read(facts, messages)
