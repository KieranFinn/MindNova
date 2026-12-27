"""只在明确确认后写入语义层。原文和节点归属始终由各自的仓库负责。"""

import uuid
from dataclasses import dataclass, replace

from domain.datetime_utils import utc_now
from domain.evidence import TERMS_VERSION, Evidence, revision_of
from domain.message import Message
from domain.node import Node
from domain.ports import History, MessageRepository, NodeRepository, RegionRepository, RelationRepository, UnitOfWork
from domain.semantic import (
    ACYCLIC, Dismissal, EvidenceRef, Interpretation, Originals, SemanticRelation, cycle_path, signature,
)
from services.drafts import Drafts
from services.errors import ConflictError, InvalidReferenceError, NotFoundError
from services.relation_service import Proposal, RelationPreview


@dataclass(frozen=True)
class Candidate:
    id: str
    from_id: str
    to_id: str
    method: str
    refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class RelationDraft:
    revision: str
    candidates: dict[str, Candidate]


@dataclass(frozen=True)
class Shown:
    relation: SemanticRelation
    evidence: dict[str, list[Evidence]]


@dataclass(frozen=True)
class _Region:
    nodes: dict[str, Node]
    messages: list[Message]
    originals: Originals
    current: dict[str, SemanticRelation]
    changed: dict[str, SemanticRelation]

    def existing(self, key: str, version: int | None = None) -> SemanticRelation:
        item = self.current.get(key)
        if not item:
            raise NotFoundError("联系不存在，可能已经撤下")
        if version is not None and version != item.version:
            raise ConflictError("这条联系已被修改，请刷新后再试", "relation_changed")
        return item

    def proof(self, item: Candidate | SemanticRelation | Dismissal) -> dict[str, list[Evidence]]:
        result: dict[str, list[Evidence]] = {"from": [], "to": []}
        for ref in item.refs:
            if quote := self.originals.quote(ref):
                result["from" if ref.node_id == item.from_id else "to"].append(quote)
        return result

    def visible(self, item: SemanticRelation) -> Shown:
        return Shown(item, self.proof(item))


class SemanticService:
    def __init__(
        self, region_repo: RegionRepository, node_repo: NodeRepository, message_repo: MessageRepository,
        repo: RelationRepository, drafts: Drafts[RelationDraft], history: History, unit_of_work: UnitOfWork,
    ):
        self.regions = region_repo
        self.nodes = node_repo
        self.messages = message_repo
        self.repo = repo
        self.drafts = drafts
        self.history = history
        self.unit_of_work = unit_of_work

    def remember(self, region_id: str, preview: RelationPreview) -> str:
        """草稿只保留编号和位置。确认、改向、再分析都从数据库重新读原话。"""
        key = str(uuid.uuid4())
        items = {item.id: Candidate(item.id, item.from_id, item.to_id, item.method, item.refs) for item in preview.items}
        self.drafts.keep(region_id, key, RelationDraft(preview.revision, items))
        return key

    async def _read(
        self, region_id: str, *, lock: bool = False, complete: bool = False, include: set[str] | None = None,
    ) -> _Region:
        if not await self.regions.get_by_id(region_id, for_update=lock):
            raise NotFoundError("区域不存在，可能已被删除")
        stored = await self.repo.get_by_region(region_id)
        required = {key for item in stored for key in (item.from_id, item.to_id)} | (include or set())
        if not complete and not required:
            return _Region({}, [], Originals(set(), []), {}, {})
        nodes = {node.id: node for node in await self.nodes.get_by_region(region_id)}
        formal = {node.id for node in nodes.values() if not node.virtual}
        messages = await self.messages.get_by_nodes(sorted(formal if complete else required & formal))
        originals = Originals(formal, messages)
        changed = {edge.id: edge.review() for edge in stored if edge.status == "active"
                   and not originals.covers(edge.from_id, edge.to_id, edge.refs)}
        return _Region(nodes, messages, originals, {item.id: item for item in stored} | changed, changed)

    async def list(self, region_id: str) -> list[SemanticRelation]:
        """供分类树等其他视图读取。不会提交调用方的事务。"""
        return list((await self._read(region_id)).current.values())

    async def shown(self, region_id: str) -> list[Shown]:
        area = await self._read(region_id)
        if area.changed:
            # 旧版修改过原话时才会走这里。拿到写锁后再看一遍，避免覆盖其他窗口的改动。
            area = await self._read(region_id, lock=True)
            if area.changed:
                first, *others = area.changed.values()
                await self._record(first, others)
                await self.unit_of_work.commit()
            else:
                await self.unit_of_work.rollback()
        return [area.visible(item) for item in area.current.values()]

    async def get(self, region_id: str, key: str) -> Shown:
        area = await self._read(region_id)
        return area.visible(area.existing(key))

    def _checked_draft(self, region_id: str, area: _Region, draft_id: str) -> RelationDraft:
        draft = self.drafts.find(region_id, draft_id)
        if revision_of(area.nodes.values(), area.messages, TERMS_VERSION) != draft.revision:
            raise ConflictError("区域内容已变动，请重新寻找联系", "draft_changed")
        return draft

    @staticmethod
    def _from_draft(draft: RelationDraft, area: _Region, proposal_id: str) -> Candidate:
        found = draft.candidates.get(proposal_id)
        if not found:
            raise InvalidReferenceError("这份预览里没有这条线索")
        if not area.originals.covers(found.from_id, found.to_id, found.refs):
            raise ConflictError("原话已失效，请重新寻找联系", "evidence_changed")
        return found

    def _candidate(self, region_id: str, area: _Region, draft_id: str, proposal_id: str) -> Candidate:
        return self._from_draft(self._checked_draft(region_id, area, draft_id), area, proposal_id)

    async def proposal(self, region_id: str, draft_id: str, proposal_id: str) -> Proposal:
        return (await self.proposals(region_id, draft_id, [proposal_id]))[0]

    async def proposals(self, region_id: str, draft_id: str, proposal_ids: list[str]) -> list[Proposal]:
        """先核对完整批次，任一证据过期都不允许开始调用模型。"""
        area = await self._read(region_id, complete=True)
        draft = self._checked_draft(region_id, area, draft_id)
        result = []
        for proposal_id in proposal_ids:
            item = self._from_draft(draft, area, proposal_id)
            proof = area.proof(item)
            result.append(Proposal(item.id, item.from_id, item.to_id, 0, [], "", proof["from"], proof["to"], method=item.method))
        return result

    async def _record(self, edge: SemanticRelation, affected: list[SemanticRelation], *, remove: bool = False) -> None:
        await self.history.record(
            edge.region_id, "relation_remove" if remove else "relation_save", edge.from_id,
            relation=edge.outline(), affected=[item.outline() for item in affected],
        )
        if remove:
            await self.repo.remove(edge.id)
        else:
            await self.repo.save(edge)
        for item in affected:
            await self.repo.save(item)

    async def save(
        self, region_id: str, interpretation: Interpretation, draft_id: str | None, proposal_id: str | None,
        *, key: str | None = None, expected: int | None = None,
    ) -> Shown:
        change = interpretation.normalize()
        area = await self._read(region_id, lock=True, complete=bool(draft_id))
        previous = area.existing(key, expected) if key else None
        ends = {change.from_id, change.to_id}
        if previous and ends != {previous.from_id, previous.to_id}:
            raise InvalidReferenceError("修改联系只能交换原来两端的方向")
        if draft_id and proposal_id:
            source = self._candidate(region_id, area, draft_id, proposal_id)
            if ends != {source.from_id, source.to_id}:
                raise InvalidReferenceError("请选择预览中的两个节点")
            method, refs = source.method, source.refs
        elif not draft_id and not proposal_id and previous:
            method, refs = previous.method, previous.refs
            if not area.originals.covers(change.from_id, change.to_id, refs):
                raise ConflictError("原话已失效，请重新选择两端的原话", "evidence_changed")
        else:
            raise InvalidReferenceError("请选择一份完整的预览")
        relation = SemanticRelation(
            **vars(change), id=previous.id if previous else str(uuid.uuid4()), region_id=region_id,
            method=method, status="active", version=previous.version + 1 if previous else 1,
            created_at=previous.created_at if previous else utc_now(), refs=refs,
        )
        affected = {k: v for k, v in area.changed.items() if k != relation.id}
        for edge in area.current.values():
            if edge.id == relation.id:
                continue
            if (edge.from_id, edge.to_id, edge.kind) == (relation.from_id, relation.to_id, relation.kind):
                raise ConflictError("这条联系已经保留，可以在已确认里修改", "duplicate_relation")
            # 同一组原话既被判作互补又被判作矛盾。保留两个判断，等待用户复核。
            if (ends == {edge.from_id, edge.to_id} and {edge.kind, relation.kind} == {"complement", "contradiction"}
                    and signature(edge.refs) == signature(relation.refs)):
                relation = replace(relation, status="review")
                if edge.status == "active":
                    affected[edge.id] = edge.review()
        cycle = cycle_path(relation, area.current.values())
        if cycle:
            path = " → ".join(area.nodes[node_id].title for node_id in cycle)
            raise ConflictError(f"这条{ACYCLIC[relation.kind]}关系会绕回原点。{path}", "relation_cycle")
        await self._record(relation, list(affected.values()))
        # 如果用户直接指定了曾忽略的两端并确认，不再同时显示为“已忽略”。
        for hidden in await self.repo.dismissals(region_id):
            if hidden.evidence_revision == signature(refs):
                await self.repo.restore(hidden.id)
        return area.visible(relation)

    async def remove(self, region_id: str, key: str, expected: int) -> None:
        area = await self._read(region_id, lock=True)
        relation = area.existing(key, expected)
        await self._record(relation, [v for k, v in area.changed.items() if k != key], remove=True)

    async def dismiss(self, region_id: str, draft_id: str, proposal_id: str) -> str:
        area = await self._read(region_id, lock=True, complete=True)
        found = self._candidate(region_id, area, draft_id, proposal_id)
        revision = signature(found.refs)
        if any(signature(edge.refs) == revision and edge.status == "active" for edge in area.current.values()):
            raise ConflictError("这条联系已经保留，请刷新列表", "already_saved")
        for item in await self.repo.dismissals(region_id):
            if item.evidence_revision == revision:
                return item.id
        a, b = sorted((found.from_id, found.to_id))
        item = Dismissal(str(uuid.uuid4()), region_id, a, b, revision, utc_now(), found.refs)
        await self.repo.dismiss(item)
        return item.id

    async def dismissals(self, region_id: str) -> list[tuple[Dismissal, dict[str, list[Evidence]]]]:
        hidden = await self.repo.dismissals(region_id)
        area = await self._read(region_id, include={key for item in hidden for key in (item.from_id, item.to_id)})
        return [(item, area.proof(item)) for item in hidden
                if area.originals.covers(item.from_id, item.to_id, item.refs)]

    async def restore(self, region_id: str, key: str) -> None:
        if not await self.regions.get_by_id(region_id, for_update=True):
            raise NotFoundError("区域不存在，可能已被删除")
        if not any(item.id == key for item in await self.repo.dismissals(region_id)):
            raise NotFoundError("没有这条忽略记录，可能已经恢复")
        await self.repo.restore(key)
