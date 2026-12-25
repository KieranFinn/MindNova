"""融合的草稿只在本次引擎运行期间有效，一刻钟后过期。界面只传选了哪几条的编号，内容都从这里取。"""

import time
import uuid
from dataclasses import dataclass, field
from typing import Callable

from domain.merge import Option
from services.errors import ConflictError

LIFETIME = 15 * 60
MOST = 16


@dataclass
class MergeDraft:
    region_id: str
    source_ids: tuple[str, str]
    # 打开时两边聊到了哪里。之后又变了，就不能拿旧的来融合
    revision: str
    options: list[Option]
    # 每个来源共几轮、模型读了几轮。本地摘录总是读全部
    turns: dict[str, tuple[int, int]]
    id: str = field(default_factory=lambda: str(uuid.uuid4()))
    expires_at: float = 0
    busy: bool = False


class MergeDrafts:
    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self.clock = clock
        self.pending: dict[str, MergeDraft] = {}

    def keep(self, draft: MergeDraft) -> MergeDraft:
        now = self.clock()
        self.pending = {key: item for key, item in self.pending.items() if item.expires_at > now or item.busy}
        while len(self.pending) >= MOST:
            self.pending.pop(next(iter(self.pending)))
        draft.expires_at = now + LIFETIME
        self.pending[draft.id] = draft
        return draft

    def find(self, region_id: str, draft_id: str) -> MergeDraft:
        draft = self.pending.get(draft_id)
        if not draft or draft.region_id != region_id or draft.expires_at <= self.clock():
            raise ConflictError("这份草稿过期了，请关掉重新打开")
        return draft

    def drop(self, draft: MergeDraft) -> None:
        self.pending.pop(draft.id, None)
