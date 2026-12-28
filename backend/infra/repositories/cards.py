"""正式卡和候选分表。所有写入由所属节点的写锁保护。"""
from dataclasses import replace

from sqlalchemy import func, select, update

from domain.analysis import KnowledgeCard
from domain.cards import Edition, Proposal, normalize
from domain.datetime_utils import naive_utc
from domain.node import Node
from infra.db import DBKnowledgeCard, DBStep
from infra.repositories.mkl import UnitRepository
from infra.schema import DBCardDraft as Draft, DBCardEdition as Version


def _initial(card: KnowledgeCard, seq: int) -> Version:
    return Version(card_id=card.id, version=1, locked=0, content=card.content,
                   created_at=naive_utc(card.created_at), seq=seq, origin="source")


class CardRepository(UnitRepository):
    async def register(self, card: KnowledgeCard) -> None:
        seq = await self.db.scalar(select(func.max(DBStep.seq)).where(
            DBStep.region_id == card.region_id, DBStep.node_id == card.node_id, DBStep.kind == "knowledge"))
        self.db.add(_initial(card, seq or 0))
        await self._track(card)
        await self.db.execute(update(Draft).where(Draft.state == "pending", Draft.node_id == card.node_id,
                                                   Draft.content == card.content).values(state="covered",content=""))
        await self._flush()

    async def editions(self, card: KnowledgeCard) -> list[Edition]:
        rows = (await self.db.scalars(select(Version).where(Version.card_id == card.id)
                                      .order_by(Version.version.desc()))).all()
        return [Edition(v.version, v.content, bool(v.locked), v.created_at, v.origin) for v in rows or [_initial(card, 0)]]

    async def write(self, card: KnowledgeCard, edition: Edition, seq: int) -> None:
        if card.version == 1 and not await self.db.get(Version, (card.id, 1)):
            self.db.add(_initial(card, 0))
        self.db.add(Version(card_id=card.id, seq=seq, version=edition.version, locked=int(edition.locked),
                            content=edition.content, created_at=naive_utc(edition.created_at), origin=edition.origin))
        await self.db.execute(update(DBKnowledgeCard).where(DBKnowledgeCard.id == card.id).values(
            content=edition.content, normalized_content=normalize(edition.content)))
        await self._track(card,edition)
        await self.db.execute(update(Draft).where(Draft.target_id == card.id, Draft.state == "pending")
                              .values(state="expired",content=""))
        await self._flush()

    async def pending(self, region_id: str, node_id: str) -> list[Proposal]:
        rows = await self.db.scalars(select(Draft).where(Draft.region_id == region_id, Draft.node_id == node_id,
                     Draft.state == "pending").order_by(Draft.created_at.desc(), Draft.id).limit(50))
        return [Proposal(r.id, r.message_id, r.source_revision, r.content, r.kind, r.target_id, r.target_version)
                for r in rows]

    async def resolve(self, node_id: str, proposal: Proposal, accepted: str | None) -> None:
        await self.db.execute(update(Draft).where(Draft.id == proposal.id, Draft.node_id == node_id)
                              .values(state="accepted" if accepted else "declined", content=""))
        if accepted:
            await self.db.execute(update(Version).where(Version.card_id == accepted, Version.version == 1)
                                  .values(origin="accepted"))
        await self._flush()

    async def at_branch(self, path: list[Node], cards: list[KnowledgeCard]) -> list[KnowledgeCard]:
        """按每一条已获授权的来源路径取分叉当时的版本，多个合法来源取最晚的界点。"""
        if len(path) <= 1 or not cards:
            return cards
        current = path[-1]
        limits = await self.limits(path)
        rows = await self.db.execute(select(Version, DBKnowledgeCard.node_id)
            .join(DBKnowledgeCard, DBKnowledgeCard.id == Version.card_id)
            .where(DBKnowledgeCard.region_id == current.region_id, DBKnowledgeCard.node_id.in_(list(limits)),
                   DBKnowledgeCard.node_id != current.id).order_by(Version.version))
        available = {}
        for version, owner in rows:
            available.setdefault(version.card_id, None)
            if version.seq <= limits[owner]:
                available[version.card_id] = version
        result = []
        for card in cards:
            if card.id not in available:
                result.append(card)
            elif old := available[card.id]:
                result.append(replace(card, content=old.content, normalized_content=normalize(old.content),
                                      version=old.version, locked=bool(old.locked)))
        return result
