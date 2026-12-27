"""提问时临时参考一个研究区域。草稿不授予持续读取权，勾选项在发送前重新检查。"""

from dataclasses import replace
from uuid import UUID, uuid4

from domain.capsule import CAPSULES
from domain.datetime_utils import naive_utc
from domain.knowledge_search import rank_knowledge
from domain.node import Node
from domain.operation import fingerprint_of
from domain.model_profiles import ModelProfiles
from domain.ports import KnowledgeRepository, MessageRepository, NodeRepository, RegionRepository
from domain.references import Candidate, Grant, Preview, Reference, Selection, as_reference, revision
from domain.region import Region
from services.drafts import Drafts
from services.errors import ConflictError, InvalidReferenceError, NotFoundError

_CHANGED = "问题、模型或参考资料已经变化，请重新选择"


def _stamp(node: Node) -> str:
    return naive_utc(node.created_at).isoformat()


class ReferenceDrafts(Drafts[Grant]):
    def revoke(self, capsule_id: str) -> None:
        self.kept = {key: item for key, item in self.kept.items() if item.region_id != capsule_id}


class ReferenceService:
    def __init__(
        self, nodes: NodeRepository, regions: RegionRepository, messages: MessageRepository, knowledge: KnowledgeRepository,
        drafts: ReferenceDrafts, profiles: ModelProfiles,
    ):
        self.nodes = nodes
        self.regions = regions
        self.messages = messages
        self.knowledge = knowledge
        self.drafts = drafts
        self.profile = profiles.chat
        self.version = profiles.version

    def _scope(self, region: Region, question: str) -> tuple[str, str, bool]:
        model = self.profile.settings
        key = fingerprint_of({
            "region": [region.id, region.name, str(region.created_at)], "question": question.strip(),
            # 同一服务的同一型号也可能分属不同账号。重新选择或编辑账号后必须再次勾选。
            "recipient": [self.profile.id, self.version, model.provider, model.model, model.base_url],
        })
        return key, model.recipient, model.provider != "fake" and not model.is_local

    async def preview(self, capsule_id: str, region_id: str, question: str, starting: bool = False) -> Preview:
        if not question.strip():
            raise InvalidReferenceError("先写好这一问，再选择参考资料")
        node = await self.nodes.get_by_id(capsule_id)
        if starting:
            if node is not None:
                raise ConflictError("这个胶囊已经存在，请重新选择", "references_changed")
            try:
                if str(UUID(capsule_id)) != capsule_id:
                    raise ValueError
            except ValueError:
                raise InvalidReferenceError("新的胶囊编号无效") from None
        elif node is None:
            raise NotFoundError("这条灵感胶囊不在了")
        elif node.region_id != CAPSULES:
            raise ConflictError("只有临时胶囊能参考研究区域", "references_changed")
        region = await self.regions.get_by_id(region_id)
        if region is None:
            raise NotFoundError("这个区域已经不在了")
        scope, recipient, remote = self._scope(region, question)
        items, revisions = await self._discover(region.id, question)
        draft_id = str(uuid4())
        self.drafts.keep(capsule_id, draft_id, Grant(_stamp(node) if node else None, region.id, scope, revisions))
        return Preview(draft_id, region.name, items, recipient, remote, self.profile.name)

    async def _discover(
        self, region_id: str, question: str, ids: tuple[str, ...] | None = None,
    ) -> tuple[list[Candidate], dict[str, str]]:
        owners = {item.id: item for item in await self.nodes.get_by_region(region_id) if not item.virtual}
        cards = [c for c in await self.knowledge.list_by_region(region_id) if c.node_id in owners]
        if ids is not None:
            by_id = {card.id: card for card in cards}
            ranked = [by_id[key] for key in ids if key in by_id]
        else:
            # 仅搜索已存的知识卡。只核对候选的那条回答，不扫描该区域对话。
            ranked = [match.card for match in rank_knowledge(cards, question, 20)]
        items, revisions = [], {}
        for card in ranked:
            answer = await self.messages.get_by_id(card.source_message_id)
            if not answer or answer.node_id != card.node_id or answer.role != "assistant" or answer.status != "completed":
                continue
            owner = owners[card.node_id]
            revisions[card.id] = revision(card, owner, answer)
            items.append(Candidate(card.id, owner.title, card.content))
        return items, revisions

    async def material(
        self, node_id: str, question: str, selection: Selection, *, starting: bool = False, for_update: bool = False,
    ) -> Reference:
        grant = self.drafts.find(node_id, selection.draft_id)
        if not 1 <= len(selection.ids) <= 3 or len(set(selection.ids)) != len(selection.ids):
            raise InvalidReferenceError("请选择 1 到 3 张不同的知识卡")
        if any(key not in grant.revisions for key in selection.ids):
            raise InvalidReferenceError("只能选择本次列出的知识卡")
        node = await self.nodes.get_by_id(node_id, for_update=for_update)
        if starting:
            if node is not None or grant.incarnation is not None:
                raise ConflictError(_CHANGED, "references_changed")
        elif not node or node.region_id != CAPSULES or _stamp(node) != grant.incarnation:
            raise ConflictError("这条胶囊的归属已经变了，请重新选择", "references_changed")
        return await self._read(grant, question, selection.ids)

    async def _read(self, grant: Grant, question: str, ids: tuple[str, ...]) -> Reference:
        region = await self.regions.get_by_id(grant.region_id)
        if not region or self._scope(region, question)[0] != grant.scope:
            raise ConflictError(_CHANGED, "references_changed")
        items, revisions = await self._discover(region.id, question, ids)
        if any(grant.revisions[key] != revisions.get(key) for key in ids):
            raise ConflictError(_CHANGED, "references_changed")
        return as_reference(region.name, items, grant)

    def activate(self, node: Node, selection: Selection, material: Reference) -> None:
        """新胶囊确实建好后，才把首问的临时许可绑定到这一笔创建记录。"""
        self.drafts.keep(node.id, selection.draft_id, replace(material.grant, incarnation=_stamp(node)))

    async def recheck(self, node_id: str, question: str, reference: Reference) -> None:
        """准备摘要可能等了很久。真正发往模型前再核对，不能沿用已失效的内容。"""
        node = await self.nodes.get_by_id(node_id)
        if not node or node.region_id != CAPSULES or _stamp(node) != reference.grant.incarnation:
            raise ConflictError(_CHANGED, "references_changed")
        await self._read(reference.grant, question, reference.ids)
