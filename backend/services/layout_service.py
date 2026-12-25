import math

from domain.analysis import LayoutPosition
from domain.history import positions_data
from domain.ports import History, LayoutRepository, NodeRepository, RegionRepository, UnitOfWork
from services.errors import InvalidReferenceError, NotFoundError


class LayoutService:
    def __init__(
        self,
        layout_repo: LayoutRepository,
        node_repo: NodeRepository,
        region_repo: RegionRepository,
        history: History,
        unit_of_work: UnitOfWork,
    ):
        self.layout_repo = layout_repo
        self.node_repo = node_repo
        self.region_repo = region_repo
        self.history = history
        self.unit_of_work = unit_of_work

    async def get(self, region_id: str) -> list[LayoutPosition]:
        if await self.region_repo.get_by_id(region_id) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        return await self.layout_repo.list_by_region(region_id)

    async def save(self, region_id: str, positions: list[LayoutPosition]) -> list[LayoutPosition]:
        if await self.region_repo.get_by_id(region_id) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        nodes = {node.id for node in await self.node_repo.get_by_region(region_id)}
        for position in positions:
            if position.region_id != region_id or position.node_id not in nodes:
                raise InvalidReferenceError("坐标里有不属于这个区域的节点")
            if not math.isfinite(position.x) or not math.isfinite(position.y):
                raise InvalidReferenceError("坐标必须是有限的数字")
        if positions:
            moved = {position.node_id: (position.x, position.y) for position in positions}
            await self.history.record(region_id, "move", **positions_data(moved))
        await self.layout_repo.upsert_many(positions)
        await self.unit_of_work.commit()
        return await self.layout_repo.list_by_region(region_id)

    async def reset(self, region_id: str) -> None:
        """忘掉手动摆过的位置，重新交给程序排。"""
        if await self.region_repo.get_by_id(region_id) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        if await self.layout_repo.list_by_region(region_id):
            await self.history.record(region_id, "tidy")
        await self.layout_repo.delete_by_region(region_id)
        await self.unit_of_work.commit()
