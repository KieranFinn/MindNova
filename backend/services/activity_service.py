from datetime import datetime

from domain.datetime_utils import utc_now
from domain.events import MessageAppended, RegionCreated
from domain.ports import NodeRepository, RegionRepository, UnitOfWork


class ActivityService:
    """记录区域和节点最近一次活动的时间，由领域事件驱动。

    对话和区域服务不需要知道有这回事；以后要加别的后续处理，也是多订阅一个事件。
    """

    def __init__(self, region_repo: RegionRepository, node_repo: NodeRepository, unit_of_work: UnitOfWork):
        self.region_repo = region_repo
        self.node_repo = node_repo
        self.unit_of_work = unit_of_work

    async def on_region_created(self, event: RegionCreated) -> None:
        await self._touch(event.region_id, event.root_node_id, utc_now())

    async def on_message_appended(self, event: MessageAppended) -> None:
        node = await self.node_repo.get_by_id(event.node_id)
        if node is not None:  # 生成期间节点可能已经被删掉
            await self._touch(node.region_id, node.id, utc_now())

    async def _touch(self, region_id: str, node_id: str, at: datetime) -> None:
        try:
            await self.node_repo.touch(node_id, at)
            await self.region_repo.touch(region_id, at)
            await self.unit_of_work.commit()
        except Exception:
            await self.unit_of_work.rollback()
            raise
