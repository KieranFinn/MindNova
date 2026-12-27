"""融合与消解。挑选不花钱；请模型提炼、生成新节点各调用一次模型，都要人点了才发生。"""

from dataclasses import dataclass, replace
from itertools import groupby

from anyio import CancelScope

from domain.analysis import KnowledgeCard
from domain.capsule import CAPSULES
from domain.datetime_utils import utc_now
from domain.evidence import Evidence, Turn, completed_turns, content_revision, revision_of
from domain.link import Link
from domain.merge import (
    SIDES,
    Merge,
    Option,
    Quote,
    clean_points,
    clean_summary,
    local_options,
    reading_of,
)
from domain.message import Message
from domain.node import Node
from domain.operation import fingerprint_of
from domain.ports import (
    GenerationRepository,
    History,
    KnowledgeRepository,
    LLMClient,
    MergeRepository,
    MessageRepository,
    NodeRepository,
    RegionRepository,
    ReportRepository,
    RepositoryIntegrityError,
    UnitOfWork,
)
from services import prompts
from services.ask_json import BAD_FORMAT, ask_json
from services.errors import AnalysisValidationError, ConflictError, InvalidReferenceError, NotFoundError
from services.merge_drafts import MergeDraft, MergeDrafts, MergeRecipient
from services.operations import Settle, unregistered

_CHANGED = "打开之后，来源又有了变化。请关掉重新打开，再挑一次"


@dataclass(frozen=True)
class MergeView:
    """拿给界面看的一次融合。来源删掉以后标题是空的，指向它的原话也不再列。"""

    merge: Merge
    titles: dict[str, str | None]
    quotes: dict[str, list[Evidence]]


@dataclass(frozen=True)
class _Sources:
    nodes: tuple[Node, Node]
    turns: dict[str, list[Turn]]
    revision: str
    cards: list[KnowledgeCard]


class MergeService:
    def __init__(
        self,
        region_repo: RegionRepository,
        node_repo: NodeRepository,
        message_repo: MessageRepository,
        knowledge_repo: KnowledgeRepository,
        report_repo: ReportRepository,
        generation_repo: GenerationRepository,
        merge_repo: MergeRepository,
        llm_client: LLMClient,
        history: History,
        unit_of_work: UnitOfWork,
        recipient: MergeRecipient,
    ):
        self.region_repo = region_repo
        self.node_repo = node_repo
        self.message_repo = message_repo
        self.knowledge_repo = knowledge_repo
        self.report_repo = report_repo
        self.generation_repo = generation_repo
        self.merge_repo = merge_repo
        self.llm_client = llm_client
        self.history = history
        self.unit_of_work = unit_of_work
        self.recipient = recipient

    def _check_recipient(self, draft: MergeDraft) -> None:
        if draft.recipient != self.recipient:
            raise ConflictError("模型设置已变化，请重新读取并确认融合模板", "profiles_changed")

    async def preview(
        self, region_id: str, source_ids: list[str], use_model: bool, drafts: MergeDrafts,
        previous_draft_id: str | None = None, recent_turns: list[int] | None = None,
    ) -> MergeDraft:
        revision = None
        if use_model and previous_draft_id:
            previous = drafts.find(region_id, previous_draft_id)
            self._check_recipient(previous)
            if previous.source_ids != tuple(source_ids):
                raise ConflictError(_CHANGED)
            revision = previous.revision
        sources = await self._sources(region_id, source_ids, revision)
        turns = {node.id: (len(sources.turns[node.id]),) * 2 for node in sources.nodes}
        if use_model:
            readings = {
                side: (node.id, reading_of(node.id, side, sources.turns[node.id], recent_turns[i] if recent_turns else None))
                for i, (side, node) in enumerate(zip(SIDES, sources.nodes))
            }
            for node, (_, reading) in zip(sources.nodes, readings.values()):
                if not reading.turns_read:
                    raise ConflictError(f"「{node.title}」最近一轮太长，超出提炼上限，请改用本地摘录")
                if not reading.lines:
                    raise ConflictError(f"「{node.title}」选中的话太短，提炼不出要点")
            user = prompts.merge_points_user([(node.title, readings[side][1].lines) for side, node in zip(SIDES, sources.nodes)])
            await self.unit_of_work.rollback()
            try:
                options = clean_points(await ask_json(self.llm_client, prompts.MERGE_POINTS_SYSTEM, user), readings)
            except ValueError as error:
                raise error if isinstance(error, AnalysisValidationError) else AnalysisValidationError(BAD_FORMAT) from error
            # 等待模型时另一窗口可能改动或融合了来源。过时的选项不发布。
            await self._sources(region_id, source_ids, sources.revision)
            turns = {node_id: (reading.turns_read, reading.turns) for node_id, reading in readings.values()}
        else:
            options = [
                option for side, node in zip(SIDES, sources.nodes)
                for option in local_options(node.id, side, sources.turns[node.id], [card for card in sources.cards if card.node_id == node.id])
            ]
        first, second = sources.nodes
        draft = MergeDraft(region_id, (first.id, second.id), sources.revision, options, turns, self.recipient)
        return drafts.keep(region_id, draft.id, draft)

    async def recover(self, draft: MergeDraft) -> MergeDraft:
        # 草稿含可能已经删除的原句。重连时先检查当前版本，不能直接返回内存副本。
        await self._sources(draft.region_id, list(draft.source_ids), draft.revision)
        return draft

    async def quotes_of(self, draft: MergeDraft) -> dict[str, list[Evidence]]:
        return await self._evidence({option.id: option.quotes for option in draft.options}, list(draft.source_ids))

    async def apply(
        self, draft: MergeDraft, selected_ids: list[str], question: str,
        merge_id: str, node_id: str, settle: Settle = unregistered,
    ) -> MergeView:
        self._check_recipient(draft)
        chosen = [option for option in draft.options if option.id in selected_ids]
        if len(chosen) != len(selected_ids):
            raise InvalidReferenceError("选中的内容不在这份草稿里")
        if {option.node_id for option in chosen} != set(draft.source_ids):
            raise InvalidReferenceError("两边各选至少一条，才能融合")
        # 先核对一遍再花钱
        sources = await self._sources(draft.region_id, list(draft.source_ids), draft.revision)
        if await self.node_repo.get_by_id(node_id) or await self.merge_repo.get(merge_id):
            raise ConflictError("融合或节点编号已经使用，请重新打开")
        user = prompts.merge_user(question, [
            (node.title, [(option.id, option.text) for option in chosen if option.node_id == node.id]) for node in sources.nodes
        ])
        await self.unit_of_work.rollback()
        try:
            title, sections, disputes = clean_summary(await ask_json(self.llm_client, prompts.MERGE_SYSTEM, user), chosen)
        except ValueError as error:
            raise error if isinstance(error, AnalysisValidationError) else AnalysisValidationError(BAD_FORMAT) from error
        merge = Merge(
            id=merge_id, region_id=draft.region_id, source_ids=draft.source_ids, result_id=node_id, question=question,
            sections=sections, disputes=disputes, quotes={option.id: option.quotes for option in chosen}, created_at=utc_now(),
        )
        # 到这里钱已经花了，人这时按停止也要存完，不能存一半
        with CancelScope(shield=True):
            await self._save(merge, title, draft.revision, settle)
            return await self.describe(merge)

    async def _save(self, merge: Merge, title: str, revision: str, settle: Settle) -> None:
        try:
            # 模型写的时候不锁库。现在先拿到写锁，再核对来源还是不是打开时的样子
            if await self.region_repo.get_by_id(merge.region_id, for_update=True) is None:
                raise NotFoundError("区域不存在，可能已被删除")
            await self._sources(merge.region_id, list(merge.source_ids), revision)
            if await self.node_repo.get_by_id(merge.result_id):
                raise ConflictError("这个节点已经建好了")
            links = tuple(Link(source_id, merge.result_id, "merge") for source_id in merge.source_ids)
            node = replace(Node.create_root(merge.result_id, merge.region_id, title), sources=links, merge_id=merge.id)
            await self.history.record(
                merge.region_id, "merge", node.id, title=node.title, merge=merge.id, sources=list(merge.source_ids),
            )
            await self.node_repo.save(node)
            await self.merge_repo.save(merge)
            await self.report_repo.mark_region_stale(merge.region_id)
            await settle(merge.id)
            await self.unit_of_work.commit()
        except RepositoryIntegrityError as error:
            await self.unit_of_work.rollback()
            raise ConflictError(_CHANGED) from error
        except BaseException:
            await self.unit_of_work.rollback()
            raise

    async def get(self, region_id: str, merge_id: str) -> MergeView:
        merge = await self.merge_repo.get(merge_id)
        if merge is None or merge.region_id != region_id:
            raise NotFoundError("这次融合不存在，可能已被删除")
        return await self.describe(merge)

    async def dissolve(self, region_id: str, merge_id: str) -> MergeView:
        """放开两个来源。融合出来的节点和它后面聊的，全都留着。"""
        if await self.region_repo.get_by_id(region_id, for_update=True) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        view = await self.get(region_id, merge_id)
        if not view.merge.active:
            return view
        at = utc_now()
        await self.history.record(region_id, "dissolve", view.merge.result_id, merge=merge_id, sources=list(view.merge.source_ids))
        await self.merge_repo.dissolve(merge_id, at)
        await self.unit_of_work.commit()
        return replace(view, merge=replace(view.merge, dissolved_at=at))

    async def describe(self, merge: Merge) -> MergeView:
        titles = {
            key: node.title if (node := await self.node_repo.get_by_id(key)) and node.region_id == merge.region_id else None
            for key in merge.source_ids
        }
        live = [key for key in merge.source_ids if titles[key] is not None]
        return MergeView(merge, titles, await self._evidence(merge.quotes, live))

    async def _evidence(self, quotes: dict[str, tuple[Quote, ...]], node_ids: list[str]) -> dict[str, list[Evidence]]:
        """把位置换成原话。原话删了、改了的，不列。"""
        messages: dict[str, Message] = {item.id: item for item in await self.message_repo.get_by_nodes(node_ids)}

        def read(quote: Quote) -> Evidence | None:
            message = messages.get(quote.message_id)
            if (message is None or message.node_id != quote.node_id or content_revision(message.content) != quote.revision
                    or not 0 <= quote.start < quote.end <= len(message.content)):
                return None
            return Evidence(
                quote.node_id, message.id, message.seq, message.role, quote.start, quote.end, quote.revision,
                message.content[quote.start:quote.end],
            )

        return {key: [found for quote in items if (found := read(quote))] for key, items in quotes.items()}

    async def _sources(self, region_id: str, source_ids: list[str], revision: str | None = None) -> _Sources:
        """两个来源现在能不能融合。给了 revision，还要和那时一模一样。"""
        if len(source_ids) != 2 or source_ids[0] == source_ids[1]:
            raise InvalidReferenceError("融合要选两个不同的节点")
        if region_id == CAPSULES:
            raise InvalidReferenceError("请先将胶囊收纳进同一个研究区域")
        nodes: list[Node] = []
        for node_id in source_ids:
            node = await self.node_repo.get_by_id(node_id)
            if node is None:
                raise NotFoundError("节点不存在，可能已被删除")
            if node.region_id != region_id:
                raise InvalidReferenceError("只能融合同一个区域里的节点")
            if node.virtual:
                raise ConflictError(f"「{node.title}」还没确认，先聊一轮再来融合")
            if await self.generation_repo.get(node_id):
                raise ConflictError(f"「{node.title}」正在回答，等它说完再融合")
            nodes.append(node)
        if busy := await self.merge_repo.busy(source_ids):
            title = next(node.title for node in nodes if node.id in busy)
            raise ConflictError(f"「{title}」已经在一次融合里了，先消解那一次")
        messages = await self.message_repo.get_by_nodes(source_ids)
        own = {key: list(items) for key, items in groupby(sorted(messages, key=lambda item: item.node_id), key=lambda item: item.node_id)}
        turns = {node.id: completed_turns(own.get(node.id, []))[0] for node in nodes}
        for node in nodes:
            if not turns[node.id]:
                raise ConflictError(f"「{node.title}」还没有完整的问答，没有内容可以融合")
        cards = [card for card in await self.knowledge_repo.list_by_region(region_id) if card.node_id in source_ids]
        salt = fingerprint_of({card.id: [card.node_id, card.source_message_id, card.content] for card in cards})
        now = revision_of(nodes, messages, salt)
        if revision and now != revision:
            raise ConflictError(_CHANGED)
        return _Sources((nodes[0], nodes[1]), turns, now, cards)
