"""预览和草稿只在本次引擎运行期间有效，一刻钟后过期。界面只传编号和选了哪几条，内容都从这里取。"""

import time
from weakref import WeakSet
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Callable, Generic, Iterator, TypeVar

from services.errors import ConflictError

T = TypeVar("T")
LIFETIME = 15 * 60
MOST = 16


@dataclass
class _Kept(Generic[T]):
    region_id: str
    value: T
    expires_at: float
    busy: bool = False


_collections = WeakSet()


def discard_region(region_id: str) -> None:
    """删除区域后让所有类型的预览一起失效。正在执行的写入仍须复核区域和版本。"""
    for collection in list(_collections):
        collection.kept = {key: item for key, item in collection.kept.items() if item.region_id != region_id}


class Drafts(Generic[T]):
    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self.clock = clock
        _collections.add(self)
        self.kept: dict[str, _Kept[T]] = {}

    def keep(self, region_id: str, draft_id: str, value: T) -> T:
        now = self.clock()
        self.kept = {key: item for key, item in self.kept.items() if item.expires_at > now or item.busy}
        while len(self.kept) >= MOST:
            oldest = next((key for key, item in self.kept.items() if not item.busy), None)
            if oldest is None:
                raise ConflictError("有太多预览正在处理，请稍后重试", "draft_busy")
            self.kept.pop(oldest)
        self.kept[draft_id] = _Kept(region_id, value, now + LIFETIME)
        return value

    def find(self, region_id: str, draft_id: str) -> T:
        return self._find(region_id, draft_id).value

    def recall(self, region_id: str, draft_id: str | None) -> T:
        """按付费请求的编号取回已经做过的预览。过期了要说清楚：钱已经花过，再来就是再花一次。"""
        try:
            return self.find(region_id, draft_id or "")
        except ConflictError as error:
            raise ConflictError("这次已经做过，但预览过期了。重新生成会再调用一次模型", "preview_expired") from error

    @contextmanager
    def using(self, region_id: str, draft_id: str) -> Iterator[T]:
        """拿它去做一件事。做成就用掉，没做成还留着；同一份不能同时用两次。"""
        item = self._find(region_id, draft_id)
        if item.busy:
            raise ConflictError("这一份正在处理，请稍等", "draft_busy")
        item.busy = True
        try:
            yield item.value
            self.kept.pop(draft_id, None)
        finally:
            item.busy = False

    def _find(self, region_id: str, draft_id: str) -> _Kept[T]:
        item = self.kept.get(draft_id)
        if not item or item.region_id != region_id or item.expires_at <= self.clock():
            raise ConflictError("这份草稿过期了，请关掉重新打开", "draft_expired")
        return item
