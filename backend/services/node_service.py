import uuid

from domain.datetime_utils import utc_now
from domain.node import Node, checked_title
from domain.ports import (
    GenerationRepository,
    KnowledgeRepository,
    LayoutRepository,
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    RegionRepository,
    ReportRepository,
    UnitOfWork,
)
from services.errors import ConflictError, InvalidReferenceError, NotFoundError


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
            # 根节点随区域一起创建，一个区域只有一个入口
            raise ConflictError("每个区域只有一个根节点，新节点要指定 parent_id")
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
    ) -> Node:
        parent = await self.node_repo.get_by_id(parent_node_id)
        if parent is None:
            raise NotFoundError("父节点不存在，可能已被删除")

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

        node = Node(
            id=str(uuid.uuid4()),
            region_id=parent.region_id,
            parent_id=parent.id,
            title=checked_title(title),
            depth=parent.depth + 1,
            created_at=utc_now(),
            fork_message_id=anchor.id if anchor else None,
        )
        await self.node_repo.save(node)
        await self.unit_of_work.commit()
        return node

    async def update_node(self, node_id: str, title: str) -> Node:
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        updated = node.rename(title)
        await self.node_repo.update(updated)
        await self.unit_of_work.commit()
        return updated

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
                raise ConflictError("节点关系里有环，无法安全删除")
            visited.add(current)
            result.append(current)
            pending.extend(children.get(current, []))
        return result

    async def delete_node(self, node_id: str) -> None:
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        region_nodes = await self.node_repo.get_by_region(node.region_id)
        subtree = self.subtree_ids(region_nodes, node_id)

        if node.parent_id is None:
            region = await self.region_repo.get_by_id(node.region_id)
            other_roots = [n for n in region_nodes if n.parent_id is None and n.id != node_id]
            if region and other_roots:
                await self.region_repo.update(region.update_root_node(other_roots[0].id))
            elif region:
                raise ConflictError("根节点不能单独删除，请删除整个区域")

        await self.knowledge_repo.delete_by_nodes(subtree)
        await self.layout_repo.delete_by_nodes(subtree)
        await self.summary_repo.delete_by_nodes(subtree)
        await self.message_repo.delete_by_nodes(subtree)
        await self.node_repo.delete_many(subtree)
        await self.generation_repo.delete_by_nodes(subtree)
        await self.report_repo.mark_region_stale(node.region_id)
        await self.unit_of_work.commit()
