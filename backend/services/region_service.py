import uuid

from domain.datetime_utils import utc_now
from domain.events import RegionCreated
from domain.node import Node
from domain.ports import (
    EventBus,
    GenerationRepository,
    History,
    HistoryRepository,
    KnowledgeRepository,
    LayoutRepository,
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    RegionRepository,
    ReportRepository,
    UnitOfWork,
)
from domain.region import Region, checked_name
from domain.storage import StorageUsage
from services.drafts import discard_region
from services.vector_cache import embeddings
from services.errors import ConflictError


class RegionService:
    def __init__(
        self,
        region_repo: RegionRepository,
        node_repo: NodeRepository,
        message_repo: MessageRepository,
        summary_repo: NodeSummaryRepository,
        event_bus: EventBus,
        layout_repo: LayoutRepository,
        knowledge_repo: KnowledgeRepository,
        report_repo: ReportRepository,
        generation_repo: GenerationRepository,
        history: History,
        history_repo: HistoryRepository,
        unit_of_work: UnitOfWork,
    ):
        self.region_repo = region_repo
        self.node_repo = node_repo
        self.message_repo = message_repo
        self.summary_repo = summary_repo
        self.event_bus = event_bus
        self.layout_repo = layout_repo
        self.knowledge_repo = knowledge_repo
        self.report_repo = report_repo
        self.generation_repo = generation_repo
        self.history = history
        self.history_repo = history_repo
        self.unit_of_work = unit_of_work

    async def create_region(
        self, name: str, description: str | None = None, region_id: str | None = None, root_id: str | None = None,
    ) -> Region:
        """界面点下去就先画出来，编号由它起；没给就在这里起。"""
        if region_id and await self.region_repo.get_by_id(region_id) or root_id and await self.node_repo.get_by_id(root_id):
            raise ConflictError("这个区域已经建好了")
        region = Region(
            id=region_id or str(uuid.uuid4()),
            name=checked_name(name),
            description=description,
            root_node_id=root_id or str(uuid.uuid4()),
            created_at=utc_now(),
        )
        root = Node.create_root(region.root_node_id, region.id, region.name)
        await self.history.record(region.id, "start", root.id, title=root.title, name=region.name)
        await self.region_repo.save(region)
        await self.node_repo.save(root)
        await self.unit_of_work.commit()
        await self.event_bus.publish(RegionCreated(region.id, root.id))
        return region

    async def list_regions(self) -> list[Region]:
        return await self.region_repo.list_all()

    async def list_nodes_by_region(self, region_id: str) -> list[Node]:
        return await self.node_repo.get_by_region(region_id)

    async def node_rounds(self, nodes: list[Node]) -> dict[str, int]:
        return await self.message_repo.count_rounds([node.id for node in nodes])

    async def get_region(self, region_id: str) -> Region | None:
        return await self.region_repo.get_by_id(region_id)

    async def update_region(
        self,
        region_id: str,
        name: str | None = None,
        description: str | None = None,
    ) -> Region:
        region = await self.region_repo.get_by_id(region_id)
        if region is None:
            raise ValueError("区域不存在，可能已被删除")
        if name is not None:
            before = region.name
            region = region.rename(name)
            if region.name != before:
                await self.history.record(region_id, "rename_region", before=before, name=region.name)
        if description is not None:
            region = region.update_description(description)
        await self.region_repo.update_details(region)
        await self.unit_of_work.commit()
        return region

    async def storage_usage(self) -> StorageUsage:
        return await self.region_repo.storage_usage()

    async def delete_region(self, region_id: str, *, expected_revision: str | None = None) -> list[str]:
        if await self.region_repo.get_by_id(region_id, for_update=True) is None:
            raise ValueError("区域不存在，可能已被删除")
        if expected_revision is not None:
            usage = await self.region_repo.region_usage(region_id)
            if not usage or usage.revision != expected_revision:
                raise ConflictError("区域在备份后有变化，未清理。请重新导出备份。")
            if usage.busy:
                raise ConflictError("这个区域还有任务在进行，请完成后再备份。")
        nodes = await self.node_repo.get_by_region(region_id)
        node_ids = [node.id for node in nodes]
        await self.knowledge_repo.delete_by_region(region_id)
        await self.report_repo.delete_by_region(region_id)
        await self.layout_repo.delete_by_region(region_id)
        await self.summary_repo.delete_by_nodes(node_ids)
        await self.message_repo.delete_by_nodes(node_ids)
        await self.node_repo.delete_many(node_ids)
        await self.generation_repo.delete_by_nodes(node_ids)
        await self.history_repo.delete_by_region(region_id)
        await self.region_repo.delete(region_id)
        await self.unit_of_work.commit()
        discard_region(region_id)
        embeddings.discard(region_id)
        if expected_revision is not None:
            await self.region_repo.reclaim_space()
        return node_ids
