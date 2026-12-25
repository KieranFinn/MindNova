import uuid
from dataclasses import replace

from domain.abstraction import Abstraction
from domain.capsule import CAPSULES
from domain.datetime_utils import utc_now
from domain.link import Link
from domain.node import Node, Placement, checked_title
from domain.ports import (
    GenerationRepository,
    History,
    KnowledgeRepository,
    LayoutRepository,
    MergeRepository,
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    RegionRepository,
    ReportRepository,
    UnitOfWork,
)
from services.errors import ConflictError, InvalidReferenceError, NotFoundError, assert_unlocked


class NodeService:
    def __init__(
        self,
        node_repo: NodeRepository,
        message_repo: MessageRepository,
        summary_repo: NodeSummaryRepository,
        region_repo: RegionRepository,
        layout_repo: LayoutRepository,
        knowledge_repo: KnowledgeRepository,
        report_repo: ReportRepository,
        generation_repo: GenerationRepository,
        merge_repo: MergeRepository,
        history: History,
        unit_of_work: UnitOfWork,
    ):
        self.node_repo = node_repo
        self.message_repo = message_repo
        self.summary_repo = summary_repo
        self.region_repo = region_repo
        self.layout_repo = layout_repo
        self.knowledge_repo = knowledge_repo
        self.report_repo = report_repo
        self.generation_repo = generation_repo
        self.merge_repo = merge_repo
        self.history = history
        self.unit_of_work = unit_of_work

    async def get_node(self, node_id: str) -> Node | None:
        return await self.node_repo.get_by_id(node_id)

    async def create_node(
        self,
        region_id: str,
        title: str,
        parent_id: str | None = None,
    ) -> Node:
        if await self.region_repo.get_by_id(region_id) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        if not parent_id:
            raise ConflictError("创建分支要指定 parent_id，添加同级根节点请使用起点接口")
        parent = await self.node_repo.get_by_id(parent_id)
        if parent is None:
            raise NotFoundError("父节点不存在，可能已被删除")
        if parent.region_id != region_id:
            raise InvalidReferenceError("父节点不属于这个区域")
        return await self.create_child_node(parent.id, title)

    async def create_child_node(
        self,
        parent_node_id: str,
        title: str,
        fork_message_id: str | None = None,
        node_id: str | None = None,
        reference_id: str | None = None,
    ) -> Node:
        """reference_id 是延伸时参考的那个节点：只连一条线说明有关，看不到它的对话。"""
        parent = await self.node_repo.get_by_id(parent_node_id, for_update=True)
        if parent is None:
            raise NotFoundError("父节点不存在，可能已被删除")

        if parent.region_id == CAPSULES:
            raise ConflictError("先把灵感胶囊放进一个区域，再从这里分支")
        if parent.virtual:
            raise ConflictError("请先确认这个主题和上层的关联，再从这里分支")
        assert_unlocked(parent)
        if reference_id:
            reference = await self.node_repo.get_by_id(reference_id)
            if reference is None:
                raise NotFoundError("参考的节点不存在，可能已被删除")
            if reference.region_id != parent.region_id or reference.id == parent.id:
                raise InvalidReferenceError("延伸要参考同一个区域里的另一个节点")

        anchor = None
        if fork_message_id:
            anchor = await self.message_repo.get_by_id(fork_message_id)
            if anchor is None:
                raise NotFoundError("要分叉的回答不存在，可能已被删除")
            if anchor.node_id != parent.id or anchor.role != "assistant":
                raise InvalidReferenceError("只能从父节点里的回答分叉")
            if anchor.status != "completed":
                raise ConflictError("这条回答还没有生成完，不能分叉")
        else:
            anchor = await self.message_repo.latest_completed_assistant(parent.id)

        new_id = await self.fresh_id(node_id)
        node = Node(
            id=new_id,
            region_id=parent.region_id,
            parent_id=parent.id,
            title=checked_title(title),
            depth=parent.depth + 1,
            created_at=utc_now(),
            fork_message_id=anchor.id if anchor else None,
            sources=(Link(reference_id, new_id, "related"),) if reference_id else (),
        )
        born = {"title": node.title, "parent": parent.id, "fork": node.fork_message_id}
        if reference_id:
            await self.history.record(node.region_id, "extend", node.id, **born, reference=reference_id)
        else:
            await self.history.record(node.region_id, "branch", node.id, **born)
        await self.node_repo.save(node)
        await self.unit_of_work.commit()
        return node

    async def fresh_id(self, wanted: str | None) -> str:
        """界面点下去就先画出来，编号由它起；没给就在这里起。"""
        if wanted and await self.node_repo.get_by_id(wanted):
            raise ConflictError("这个节点已经建好了")
        return wanted or str(uuid.uuid4())

    async def roots(self, region_id: str) -> list[Node]:
        nodes = await self.node_repo.get_by_region(region_id)
        roots = [node for node in nodes if node.parent_id is None]
        if not roots:
            raise NotFoundError("找不到区域起点，请重新打开区域")
        return roots

    async def add_root(self, region_id: str, title: str, node_id: str | None = None) -> Node:
        if await self.region_repo.get_by_id(region_id, for_update=True) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        node = Node.create_root(await self.fresh_id(node_id), region_id, checked_title(title))
        await self.history.record(region_id, "root", node.id, title=node.title)
        await self.node_repo.save(node)
        await self.report_repo.mark_region_stale(region_id)
        await self.unit_of_work.commit()
        return node

    async def apply_abstraction(
        self, region_id: str, roots: list[Node], proposal: Abstraction, ids: list[str] | None = None,
    ) -> Node:
        """ids 是预览时就定下的编号，先是上层，后面依次是建议的方向。"""
        parent_id, *sibling_ids = ids or [str(uuid.uuid4()) for _ in range(1 + len(proposal.siblings))]
        region = await self.region_repo.get_by_id(region_id)
        if region is None:
            raise NotFoundError("区域不存在，可能已被删除")
        if not proposal.parent:
            raise ConflictError("没有合适的共同主题")
        parent = replace(
            Node.create_root(parent_id, region_id, checked_title(proposal.parent)),
            abstraction_reason=proposal.reason,
        )
        siblings = [parent.suggest_child(node_id, item.title, item.question) for node_id, item in zip(sibling_ids, proposal.siblings, strict=True)]
        try:
            # 模型分析期间不锁库。采用时先取得写锁，再核对有无增删、改名或新对话。
            changed = await self.region_repo.replace_root(region_id, region.root_node_id, parent.id)
            now = await self.roots(region_id)
            for root in now:
                assert_unlocked(root)
            if not changed or now != roots:
                raise ConflictError("起点已变化，请重新抽象")
            await self.history.record(
                region_id, "abstract", parent.id, title=parent.title, reason=proposal.reason,
                children=[node.id for node in roots],
                suggestions=[{"id": node.id, "title": node.title} for node in siblings],
            )
            await self.node_repo.attach_roots(region_id, parent.id)
            for node in (parent, *siblings):
                await self.node_repo.save(node)
            await self.report_repo.mark_region_stale(region_id)
            await self.unit_of_work.commit()
        except Exception:
            await self.unit_of_work.rollback()
            raise
        return parent

    async def confirm_virtual(self, node_id: str) -> Node:
        node = await self.node_repo.get_by_id(node_id, for_update=True)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        if not node.virtual:
            raise ConflictError("这个节点已经是正式节点")
        if await self.generation_repo.get(node_id):
            raise ConflictError("请等本轮回答完成")
        answer = await self.message_repo.latest_completed_assistant(node_id)
        questions = await self.message_repo.get_by_request(node_id, answer.request_id, "user") if answer and answer.request_id else []
        if not questions:
            raise ConflictError("请先完成一轮对话，再确认关联")
        await self.history.record(node.region_id, "confirm", node_id, title=node.title)
        if not await self.node_repo.confirm_virtual(node_id):
            raise ConflictError("节点已变化，请重新打开区域")
        await self.report_repo.mark_region_stale(node.region_id)
        await self.unit_of_work.commit()
        return replace(node, virtual=False, suggested_question=None)

    async def update_node(self, node_id: str, title: str) -> Node:
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        if node.virtual:
            raise ConflictError("请先完成对话并确认关联，再重命名")
        assert_unlocked(node)
        updated = node.rename(title)
        if updated.title != node.title:
            await self.history.record(node.region_id, "rename", node_id, before=node.title, title=updated.title)
        await self.node_repo.update_title(updated)
        await self.unit_of_work.commit()
        return updated

    async def place(self, node_id: str, placement: Placement) -> Node:
        """放到图谱旁边的独立区，或者放回来。只改放在哪，正在融合、只能看的也可以。"""
        node = await self.node_repo.get_by_id(node_id, for_update=True)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        if node.region_id == CAPSULES:
            raise ConflictError("灵感胶囊还不在图谱上，先放进一个区域")
        if node.virtual:
            raise ConflictError("待探索的方向还没确认，不能单独放")
        if node.placement == placement:
            return node
        await self.history.record(node.region_id, "placement", node_id, to=placement)
        await self.node_repo.place(node, placement)
        await self.unit_of_work.commit()
        return replace(node, placement=placement)

    def subtree_ids(self, nodes: list[Node], root_id: str) -> list[str]:
        children: dict[str | None, list[str]] = {}
        for node in nodes:
            children.setdefault(node.parent_id, []).append(node.id)
        result: list[str] = []
        pending = [root_id]
        visited: set[str] = set()
        while pending:
            current = pending.pop()
            if current in visited:
                raise ConflictError("节点关系里有环，无法安全修改")
            visited.add(current)
            result.append(current)
            pending.extend(children.get(current, []))
        return result

    async def delete_node(self, node_id: str) -> None:
        # 两个窗口同时删除各自的起点时，后一个必须看到前一个删除后的树。
        node = await self.node_repo.get_by_id(node_id, for_update=True)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        region_nodes = await self.node_repo.get_by_region(node.region_id)
        subtree = self.subtree_ids(region_nodes, node_id)

        if busy := await self.merge_repo.busy(subtree):
            title = next(item.title for item in region_nodes if item.id in busy)
            raise ConflictError(f"「{title}」正在一次融合里，先消解，再删除")

        other_roots = [item for item in region_nodes if item.parent_id is None and item.id != node_id]
        if node.parent_id is None and not other_roots:
            raise ConflictError("最后一个根节点不能单独删除，请删除整个区域")
        await self.history.record(node.region_id, "delete", node_id, title=node.title, nodes=subtree)

        if node.parent_id is None:
            region = await self.region_repo.get_by_id(node.region_id)
            if region and region.root_node_id == node.id:
                if not await self.region_repo.replace_root(region.id, node.id, other_roots[0].id):
                    raise ConflictError("区域起点已变化，请重新打开区域")

        await self.erase(subtree)
        await self.report_repo.mark_region_stale(node.region_id)
        await self.unit_of_work.commit()

    async def erase(self, node_ids: list[str]) -> None:
        """删掉这些节点和里面的一切，由调用方提交。"""
        await self.knowledge_repo.delete_by_nodes(node_ids)
        await self.layout_repo.delete_by_nodes(node_ids)
        await self.summary_repo.delete_by_nodes(node_ids)
        await self.message_repo.delete_by_nodes(node_ids)
        await self.node_repo.delete_many(node_ids)
        await self.generation_repo.delete_by_nodes(node_ids)
