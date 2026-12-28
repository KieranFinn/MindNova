"""版本是追加的。只准在来源节点改写，待确认的原句不参加检索。"""
import uuid

from domain.analysis import KnowledgeCard
from domain.capsule import CAPSULES
from domain.cards import CardChanges, Edition, Proposal, normalize
from domain.datetime_utils import utc_now
from domain.evidence import content_revision
from domain.node import Node
from domain.ports import History, KnowledgeRepository, MessageRepository, NodeRepository, UnitOfWork
from domain.study import StudyStore
from services.knowledge_units import KnowledgeUnits
from services.errors import ConflictError, InvalidReferenceError, NotFoundError, assert_unlocked


class CardEditor:
    def __init__(self, nodes: NodeRepository, messages: MessageRepository, knowledge: KnowledgeRepository,
                 changes: CardChanges, events: StudyStore, history: History, uow: UnitOfWork):
        self.nodes, self.messages, self.knowledge, self.changes = nodes, messages, knowledge, changes
        self.events, self.history, self.uow = events, history, uow

    async def _owner(self, node_id: str, writing: bool) -> Node:
        node = await self.nodes.get_by_id(node_id, for_update=writing)
        if not node or node.virtual or node.region_id == CAPSULES:
            raise NotFoundError("该来源已不可用。")
        if writing:
            assert_unlocked(node)
        return node

    async def _cards(self, node: Node) -> dict[str, KnowledgeCard]:
        cards = await self.knowledge.list_by_region(node.region_id)
        return {c.id: c for c in cards if c.node_id == node.id}

    async def _source(self, node_id: str, message_id: str):
        item = await self.messages.get_by_id(message_id)
        if not item or item.node_id != node_id or item.role != "assistant" or item.status != "completed":
            raise ConflictError("来源回答已变化。")
        return item

    async def editions(self, node_id: str, card_id: str) -> list[Edition]:
        cards = await self._cards(await self._owner(node_id, False))
        if not (card := cards.get(card_id)):
            raise NotFoundError("请在原节点查看历史版本。")
        await self._source(node_id, card.source_message_id)
        return await self.changes.editions(card)

    async def revise(self, node_id: str, card_id: str, version: int, content: str | None,
                     locked: bool | None, restore: int | None) -> None:
        if sum(item is not None for item in (content, locked, restore)) != 1:
            raise InvalidReferenceError("一次只能提交一种修改。")
        node = await self._owner(node_id, True)
        cards = await self._cards(node)
        card = cards.get(card_id)
        if not card or card.version != version:
            raise ConflictError("知识卡有变化，请刷新。")
        if card.locked and locked is not False:
            raise ConflictError("请先解除卡片保护。")
        source = await self._source(node_id, card.source_message_id)
        if restore is not None:
            old = next((v for v in await self.changes.editions(card) if v.version == restore), None)
            if not old:
                raise InvalidReferenceError("找不到这个版本。")
            text, origin, kind = old.content, "restore", "card.restored"
        elif content is not None:
            text, origin, kind = content.strip(), "edit", "card.revised"
            if not text or len(text) > 3000:
                raise InvalidReferenceError("知识卡正文限 1 至 3000 个字符。")
        else:
            text, origin, kind = card.content, "protect", "card.locked"
        active = card.locked if locked is None else locked
        if card.content == text and active == card.locked:
            return
        normalized = normalize(text)
        if text != card.content and any(c.id != card.id and c.normalized_content == normalized for c in cards.values()):
            raise ConflictError("这里已经有相同的卡片。")
        edition = Edition(version + 1, text, active, utc_now(), origin, restore)
        seq = await self.events.record(
            region_id=node.region_id, node_id=node_id, message_id=source.id,
            source_revision=content_revision(source.content), kind=kind, subject_id=card_id,
            version=edition.version, operation_id=f"{card_id}:{edition.version}",
            evidence={"title": text[:72], "content": text[:3000], "before": card.content[:3000],
                      "locked": active, "restored": restore})
        await self.changes.write(card, edition, seq)
        await self.uow.commit()

    async def _proposals(self, node: Node) -> list[Proposal]:
        if not (await self.events.policy(node.region_id, "")).suggest_cards:
            return []
        return await self.changes.pending(node.region_id, node.id)

    @staticmethod
    def _available(cards: dict[str, KnowledgeCard], row: Proposal, source: str) -> bool:
        # 预览和提交都按原句、来源版本及当前目标的锁定状态复核。
        if (row.kind not in ("new", "correction", "conflict", "supplement")
                or not row.content.strip() or row.content not in source or content_revision(source) != row.source_revision):
            return False
        if not row.target_id:
            return row.target_version is None
        target = cards.get(row.target_id)
        return target is not None and not target.locked and target.version == row.target_version

    async def pending(self, node_id: str) -> list[Proposal]:
        node = await self._owner(node_id, False)
        rows = await self._proposals(node)
        if not rows:
            return []
        cards = await self._cards(node)
        known = {c.normalized_content for c in cards.values()}
        visible = {m.id: m.content for m in await self.messages.get_by_node(node_id)
                   if m.status == "completed" and m.role == "assistant" and m.node_id == node_id}
        valid = []
        for row in rows:
            normalized = normalize(row.content)
            source = visible.get(row.message_id)
            if source and normalized not in known and self._available(cards, row, source):
                valid.append(row)
                known.add(normalized)
        return valid

    async def decide(self, node_id: str, proposal_id: str, accept: bool) -> None:
        node = await self._owner(node_id, True)
        row = next((p for p in await self._proposals(node) if p.id == proposal_id), None)
        if not row:
            raise ConflictError("这条摘录已处理或关闭。")
        accepted = None
        if accept:
            cards = await self._cards(node)
            source = await self._source(node.id, row.message_id)
            if not self._available(cards, row, source.content):
                raise ConflictError("原文或关联的卡片已变化，请重新核对。")
            normalized = normalize(row.content)
            if any(c.normalized_content == normalized for c in cards.values()):
                raise ConflictError("已收录同一内容。")
            accepted = str(uuid.uuid4())
            card = KnowledgeCard(accepted, node.region_id, node_id, source.id, row.content, normalized, utc_now())
            await self.history.record(node.region_id, "knowledge", node_id, cards=[accepted], origin="accepted")
            await self.knowledge.save(card)
        await self.changes.resolve(node_id, row, accepted)
        if accepted:
            operation = row.operation
            await self.events.record(region_id=node.region_id, node_id=node.id, message_id=row.message_id,
                source_revision=row.source_revision, kind="card.accepted", subject_id=accepted, version=1,
                operation_id=row.id, evidence={"title":row.content[:72], "content":row.content,
                                             "operation":operation, "origin":"excerpt"})
            if row.target_id and row.target_version:
                relation = {"ADD_BOUNDARY":"boundary", "ADD_EXAMPLE":"example", "REFINE":"contrasts",
                            "CONFLICT":"contrasts"}.get(operation, "supports")
                await KnowledgeUnits(self).connect(node.id, node.region_id, accepted, 1, row.target_id,
                                                    row.target_version, relation, accepted=True)
        await self.uow.commit()
