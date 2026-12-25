from dataclasses import replace

from domain.analysis import LayoutPosition
from domain.capsule import CAPSULE_LIMIT, CAPSULES, in_queue_order
from domain.datetime_utils import naive_utc, utc_now
from domain.history import asked_data, rounds_of
from domain.node import Node, checked_title
from domain.ports import (
    GenerationRepository,
    History,
    LayoutRepository,
    MessageRepository,
    NodeRepository,
    RegionRepository,
    ReportRepository,
    UnitOfWork,
)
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

    async def queue(self) -> list[tuple[Node, int]]:
        """每条胶囊和它聊了几轮。"""
        capsules = await self._ordered()
        rounds = await self.message_repo.count_rounds([node.id for node in capsules])
        return [(node, rounds.get(node.id, 0)) for node in capsules]

    async def create(self, title: str, capsule_id: str | None = None) -> Node:
        node = Node.create_root(await self.nodes.fresh_id(capsule_id), CAPSULES, checked_title(title))
        await self.node_repo.save(node)
        for old in (await self._ordered())[CAPSULE_LIMIT:]:
            # 正在回答的先留着，下次再轮到它
            if not await self.generation_repo.get(old.id):
                await self.nodes.erase([old.id])
        await self.unit_of_work.commit()
        return node

    async def delete(self, capsule_id: str) -> None:
        await self._capsule(capsule_id)
        await self.nodes.erase([capsule_id])
        await self.unit_of_work.commit()

    async def adopt(self, capsule_id: str, region_id: str, place: tuple[float, float] | None = None) -> Node:
        """放进区域，变成一个独立的起点。从图谱上放下的，就待在放下的地方。"""
        if await self.region_repo.get_by_id(region_id, for_update=True) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        capsule = await self._capsule(capsule_id)
        # 从放进来的这一刻算起，图谱上才会排在已有起点的后面
        node = replace(capsule, region_id=region_id, created_at=utc_now())
        messages = [item for item in await self.message_repo.outlines(CAPSULES) if item.node_id == capsule_id]
        await self.history.record(
            region_id, "capsule", node.id, title=node.title,
            asked=[asked_data(*item) for item in rounds_of(messages)],
            position={"nodeId": node.id, "x": place[0], "y": place[1]} if place else None,
        )
        await self.node_repo.move(node.id, region_id, node.created_at)
        if place:
            await self.layout_repo.upsert_many([LayoutPosition(region_id, node.id, *place)])
        await self.report_repo.mark_region_stale(region_id)
        await self.unit_of_work.commit()
        return node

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
