"""手动提取、搜索与删除。候选维护和正式卡共用来源与版本边界。"""
import uuid

from domain.analysis import KnowledgeCard
from domain.capsule import CAPSULES
from domain.cards import normalize
from domain.datetime_utils import utc_now
from domain.knowledge_search import KnowledgeMatch, rank_knowledge
from domain.figure_blocks import prose
from domain.ports import History, KnowledgeRepository, LLMClient, MessageRepository, NodeRepository, RepositoryIntegrityError, UnitOfWork
from services import prompts
from services.visibility import require_node
from services.answer_context import completed_assistant
from services.ask_json import BAD_FORMAT, ask_json
from services.context_manager import ContextManager
from services.errors import AnalysisValidationError, ConflictError, InvalidReferenceError, NotFoundError, assert_unlocked
from services.operations import Settle, unregistered


class KnowledgeCards:
    def __init__(self, nodes: NodeRepository, messages: MessageRepository, cards: KnowledgeRepository,
                 client: LLMClient, context: ContextManager, history: History, uow: UnitOfWork):
        self.node_repo, self.message_repo, self.knowledge_repo = nodes, messages, cards
        self.client, self.context_manager, self.history, self.unit_of_work = client, context, history, uow

    async def extract_knowledge(self, node_id: str, message_id: str, settle: Settle = unregistered) -> list[KnowledgeCard]:
        node = await require_node(self.node_repo, node_id)
        source = await completed_assistant(self.message_repo, node_id, message_id)
        if node.region_id == CAPSULES:
            raise ConflictError("先把灵感胶囊放进一个区域，再提取知识")
        assert_unlocked(node)
        # 本次的去重和版本清单来自同一个可见快照。写入时再持锁核对。
        visible = await self.context_manager.visible_cards(node, self.knowledge_repo)
        before = {c.id: c.version for c in visible}
        known = {c.normalized_content for c in visible}
        answer = await ask_json(
            self.client, prompts.KNOWLEDGE_SYSTEM,
            prompts.knowledge_user(source.id, await self.message_repo.question_of(source), prose(source.content)),
        )
        cards = answer.get("cards")
        if not isinstance(cards, list):
            raise AnalysisValidationError(BAD_FORMAT)
        fresh: list[KnowledgeCard] = []
        for item in cards[:24]:
            if not isinstance(item, dict) or item.get("source_message_id", source.id) != source.id:
                raise AnalysisValidationError(BAD_FORMAT)
            content = item.get("content")
            if not isinstance(content, str) or not content.strip() or len(content) > 3000:
                raise AnalysisValidationError(BAD_FORMAT)
            normalized = normalize(content)
            if normalized in known:
                continue
            fresh.append(
                KnowledgeCard(
                    id=str(uuid.uuid4()),
                    region_id=node.region_id,
                    node_id=node.id,
                    source_message_id=source.id,
                    content=content.strip(),
                    normalized_content=normalized,
                    created_at=utc_now(),
                )
            )
            known.add(normalized)
        if not fresh:
            return await self.list_knowledge(node_id)
        # 提取的这几秒里，它可能刚被拿去融合
        try:
            held = await require_node(self.node_repo, node_id, writing=True)
            assert_unlocked(held)
            current = await completed_assistant(self.message_repo, node_id, message_id)
            if (held.region_id != node.region_id or held.adoption_version != node.adoption_version
                    or current.content != source.content or before != {c.id: c.version for c in
                        await self.context_manager.visible_cards(held, self.knowledge_repo)}):
                raise ConflictError("来源或知识卡已更新，本次提取已丢弃。")
        except (ConflictError, InvalidReferenceError, NotFoundError):
            await self.unit_of_work.rollback()
            raise
        await self.history.record(node.region_id, "knowledge", node.id, cards=[card.id for card in fresh])
        try:
            for card in fresh:
                await self.knowledge_repo.save(card)
            await settle(None)
            await self.unit_of_work.commit()
        except RepositoryIntegrityError:
            await self.unit_of_work.rollback()
        return await self.list_knowledge(node_id)

    async def list_knowledge(self, node_id: str) -> list[KnowledgeCard]:
        node = await require_node(self.node_repo, node_id)
        return await self.context_manager.visible_cards(node, self.knowledge_repo)

    async def search_knowledge(self, node_id: str, question: str, limit: int = 20) -> list[KnowledgeMatch]:
        return rank_knowledge(await self.list_knowledge(node_id), question, limit)

    async def delete_knowledge(self, node_id: str, card_id: str, version: int | None = None) -> None:
        """知识会被带进之后的对话，所以记错了的必须能删掉。"""
        # 先取得写锁，再核对可见路径和实际持有者，不能在来源冻结后沿旧快照删除。
        owner = await require_node(self.node_repo, node_id, writing=True)
        visible = await self.context_manager.visible_cards(owner, self.knowledge_repo)
        card = next((card for card in visible if card.id == card_id), None)
        if card is None:
            raise NotFoundError("知识卡不存在，或在当前分支里不可见")
        if card.node_id != node_id:
            raise ConflictError("这张卡来自上游，请回到来源节点修改。")
        if card.locked or (version is not None and version != card.version):
            raise ConflictError("知识卡已锁定或有新版本，请刷新后再操作。")
        if owner.region_id != card.region_id:
            raise NotFoundError("知识卡的来源已经变化")
        assert_unlocked(owner)
        await self.history.record(card.region_id, "forget", card.node_id, cards=[card_id])
        await self.knowledge_repo.delete(card_id)
        await self.unit_of_work.commit()
