from dataclasses import replace

from domain.analysis import LayoutPosition
from domain.capsule import CAPSULE_LIMIT, CAPSULES, Adoptions, conversation_revision, in_queue_order, return_blocker
from domain.datetime_utils import naive_utc, utc_now
from domain.history import MessageOutline, asked_data, rounds_of
from domain.message import Message
from domain.node import Node, Placement, checked_title
from domain.ports import (
    GenerationRepository,
    History,
    HistoryRepository,
    LayoutRepository,
    MessageRepository,
    NodeRepository,
    RegionRepository,
    ReportRepository,
    UnitOfWork,
)
from services.capsule_references import ReferenceDrafts
from services.errors import ConflictError, NotFoundError
from services.node_service import NodeService

_GONE = "这条灵感胶囊不在了，可能已经被新的顶掉"


class CapsuleService:
    def __init__(
        self,
        node_repo: NodeRepository,
        message_repo: MessageRepository,
        region_repo: RegionRepository,
        layout_repo: LayoutRepository,
        report_repo: ReportRepository,
        generation_repo: GenerationRepository,
        nodes: NodeService,
        history: History,
        unit_of_work: UnitOfWork,
        adoptions: Adoptions,
        steps: HistoryRepository,
        reference_drafts: ReferenceDrafts,
    ):
        self.node_repo = node_repo
        self.message_repo = message_repo
        self.region_repo = region_repo
        self.layout_repo = layout_repo
        self.report_repo = report_repo
        self.generation_repo = generation_repo
        self.nodes = nodes
        self.history = history
        self.unit_of_work = unit_of_work
        self.adoptions = adoptions
        self.steps = steps
        self.reference_drafts = reference_drafts

    async def queue(self) -> list[tuple[Node, int]]:
        """每条胶囊和它聊了几轮。"""
        capsules = await self._ordered()
        rounds = await self.message_repo.count_rounds([node.id for node in capsules])
        referenced = await self.adoptions.with_references([node.id for node in capsules])
        return [(replace(node, has_references=node.id in referenced), rounds.get(node.id, 0)) for node in capsules]

    async def create(self, title: str, capsule_id: str | None = None) -> Node:
        node = Node.create_root(await self.nodes.fresh_id(capsule_id), CAPSULES, checked_title(title))
        await self.node_repo.save(node)
        evicted = []
        for old in (await self._ordered())[CAPSULE_LIMIT:]:
            # 正在回答的先留着，下次再轮到它
            if not await self.generation_repo.get(old.id):
                await self.nodes.erase([old.id])
                evicted.append(old.id)
        await self.unit_of_work.commit()
        for old_id in evicted:
            self.reference_drafts.revoke(old_id)
        return node

    async def delete(self, capsule_id: str) -> None:
        await self._capsule(capsule_id)
        await self.nodes.erase([capsule_id])
        await self.unit_of_work.commit()
        self.reference_drafts.revoke(capsule_id)

    async def adopt(
        self, capsule_id: str, region_id: str, place: tuple[float, float] | None = None, confirm_references: bool = False,
        placement: Placement = "main",
    ) -> tuple[Node, int]:
        """放进区域，变成一个独立的起点。从图谱上放下的，就待在放下的地方。"""
        if await self.region_repo.get_by_id(region_id, for_update=True) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        capsule = await self._capsule(capsule_id)
        if await self.adoptions.reading(capsule_id):
            raise ConflictError("正在参考研究区域，等本轮回答结束后再放入", "references_in_use")
        if not confirm_references and await self.adoptions.with_references([capsule_id]):
            raise ConflictError("历史对话可能引用了研究资料，请重新确认收纳", "references_unconfirmed")
        # 从放进来的这一刻算起，图谱上才会排在已有起点的后面
        node = replace(capsule, region_id=region_id, created_at=utc_now(), placement=placement)
        # 只读这条胶囊。回放、撤回凭证和轮数取同一份对话快照。
        messages = await self.message_repo.get_by_node(node.id)
        outlines = [MessageOutline(m.id, m.node_id, m.role, m.status, m.created_at) for m in messages]
        # 只保存问题和已完成回答的指纹。收纳时正在写的最后一条允许在区域内正常收尾。
        sealed = messages[:-1] if messages and messages[-1].status == "generating" else messages
        await self.history.record(
            region_id, "capsule", node.id, title=node.title, placement=placement,
            sealedCount=len(sealed),
            asked=[asked_data(*item) for item in rounds_of(outlines)],
            position={"nodeId": node.id, "x": place[0], "y": place[1]} if place else None,
        )
        revision = conversation_revision(sealed)
        version = await self.adoptions.record(node, revision)
        await self.node_repo.move(node.id, region_id, node.created_at)
        if placement == "independent":
            await self.node_repo.place(node, placement)
        if place:
            await self.layout_repo.upsert_many([LayoutPosition(region_id, node.id, *place)])
        await self.report_repo.mark_region_stale(region_id)
        await self.unit_of_work.commit()
        self.reference_drafts.revoke(capsule_id)
        return _summary(replace(node, adoption_version=version), messages)

    async def return_to_queue(
        self, node_id: str, expected: int, request_id: str, *, allow_continued: bool = False,
    ) -> tuple[Node, int]:
        """先锁定节点，再核对步骤、版本、引用和队列容量。撤回不是新建，绝不挤掉队尾。"""
        node = await self.node_repo.get_by_id(node_id, for_update=True)
        if node is None:
            raise NotFoundError("这个节点已经不在了")
        if previous := await self.adoptions.returned(request_id):
            if (previous.node_id, previous.step_seq) != (node.id, expected):
                raise ConflictError("同一请求编号对应了不同的收纳", "request_reused")
            if node.region_id == CAPSULES:
                return _summary(node, await self.message_repo.get_by_node(node.id))
            raise ConflictError("已经撤回过，它后来又放进了区域", "adoption_changed")
        record = await self.adoptions.current(node)
        if not record or record.step_seq != expected:
            raise ConflictError("没有这次收纳的有效记录，请重新打开区域", "adoption_changed")
        region = await self.region_repo.get_by_id(node.region_id, for_update=True)
        if region is None:
            raise NotFoundError("原区域已经不在了")
        if await self.generation_repo.get(node.id) or await self.adoptions.in_use(region.id):
            raise ConflictError("正在回答或分析，等它完成后再撤回", "capsule_busy")
        nodes = await self.node_repo.get_by_region(region.id)
        if node.merge_id or node.locked_by:
            raise _blocked("收纳后参与过融合，需要保留融合来源，不能转回临时队列")
        if node.parent_id and any(link.kind == "lift" and link.source_id == node.parent_id for link in node.sources):
            raise _blocked("请先移回星图，右键选「独立成一条思路」，再退回胶囊")
        if any(item.parent_id == node.id and any(link.source_id == node.id and link.kind == "lift"
                                                for link in item.sources) for item in nodes):
            raise _blocked("还有归在这条思路下的节点，请先在星图上右键将它们独立出来")
        if node.parent_id or node.sources or any(
            item.parent_id == node.id or any(link.source_id == node.id for link in item.sources) for item in nodes
        ):
            raise _blocked("分支或来源依赖这段对话，需保留在本区域，不要为退回胶囊删除分支")
        roots = [item.id for item in nodes if item.id != node.id and not item.parent_id]
        if not roots:
            raise _blocked("区域至少要留下一个起点，请先点「新思路」创建另一个起点")
        steps = await self.steps.list_by_region(region.id)
        if reason := return_blocker(record, steps, allow_continued=allow_continued):
            raise _blocked(reason)
        messages = await self.message_repo.get_by_node(node.id)
        if conversation_revision(messages) != record.revision:
            if not allow_continued:
                raise _blocked("收纳后对话已改变")
            original = next(item.data for item in steps if item.seq == expected)
            # 旧记录用当时的问题和回答定位完整前缀，绝不在旧记录上伪造收纳凭证。
            count = original.get("sealedCount")
            if count is None:
                count = sum(1 + int(bool(pair.get("answer"))) for pair in original.get("asked", []))
            if not 0 <= count < len(messages) or conversation_revision(messages[:count]) != record.revision:
                raise _blocked("原始对话已改动，无法确认这次收纳的完整内容")
            # 允许继续独立聊天。不能把区域上下文、知识卡和其他节点的摘要带到全局胶囊。
            # 小票里的摘要名称是当时的标题。只允许本节点单独的摘要，兼容节点改名。
            own_names = {node.title, original.get("title")}
            for step in steps:
                if step.node_id == node.id and step.seq > expected and step.kind == "rename":
                    own_names.update((step.data.get("before"), step.data.get("title")))
            for message in messages[count:]:
                trace = message.context
                if message.status == "generating" or (trace and (
                    trace.inherited_messages or trace.knowledge_ids or trace.reference_ids or trace.merge_ids
                    or len(trace.summarized_nodes) > 1 or any(name not in own_names for name in trace.summarized_nodes)
                )):
                    raise _blocked("收纳后的对话引用了区域资料，需留在这个研究区域")
        ids = {message.id for message in messages}
        reports = await self.report_repo.list_by_region(region.id)
        if any(ids.intersection(report.content.get("source_ids", [])) for report in reports):
            raise _blocked("Big Bang 引用了这段对话，需要保留来源")
        if await self.adoptions.referenced(node):
            raise _blocked("检查关系网和知识层级中的分组。仍有知识卡、来源或静态图示引用时，请留在本区域")
        if len(await self.node_repo.get_by_region(CAPSULES)) >= CAPSULE_LIMIT:
            # 旧客户端仍按旧名称引导到同一处长期存放位置。
            area = "自由区" if allow_continued else "独立区"
            raise _blocked(f"灵感胶囊已满 {CAPSULE_LIMIT} 条，请先腾出位置，或在本区的{area}暂存")

        root = roots[0] if region.root_node_id == node.id else region.root_node_id
        moved = replace(node, region_id=CAPSULES, created_at=utc_now(), placement="main", adoption_version=None)
        try:
            await self.history.record(region.id, "capsule_return", node.id, title=node.title, nodes=[node.id],
                                      regionId=region.id, rootNodeId=root, adoptionVersion=expected)
            if root != region.root_node_id and not await self.region_repo.replace_root(region.id, node.id, root):
                raise ConflictError("默认起点已变化，请重新打开区域", "adoption_changed")
            await self.layout_repo.delete_by_nodes([node.id])
            await self.node_repo.place(node, "main")
            await self.adoptions.close(record, request_id)
            await self.node_repo.move(node.id, CAPSULES, moved.created_at)
            await self.report_repo.mark_region_stale(region.id)
            await self.unit_of_work.commit()
        except Exception:
            await self.unit_of_work.rollback()
            raise
        self.reference_drafts.revoke(node_id)
        return _summary(moved, messages)

    async def _ordered(self) -> list[Node]:
        return in_queue_order([
            replace(
                node,
                created_at=naive_utc(node.created_at),
                last_active_at=naive_utc(node.last_active_at) if node.last_active_at else None,
            )
            for node in await self.node_repo.get_by_region(CAPSULES)
        ])

    async def _capsule(self, capsule_id: str) -> Node:
        node = await self.node_repo.get_by_id(capsule_id, for_update=True)
        if node is None:
            raise NotFoundError(_GONE)
        if node.region_id != CAPSULES:
            raise ConflictError("它已经放进区域里了")
        return node


def _summary(node: Node, messages: list[Message]) -> tuple[Node, int]:
    referenced = any(m.context and m.context.reference_ids for m in messages)
    rounds = sum(m.role == "assistant" and m.status == "completed" for m in messages)
    return replace(node, has_references=referenced), rounds


def _blocked(reason: str) -> ConflictError:
    return ConflictError(reason, "return_blocked")
