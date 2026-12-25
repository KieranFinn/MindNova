"""融合前挑内容的草稿。"""

import uuid
from dataclasses import dataclass, field

from domain.merge import Option
from services.drafts import Drafts


@dataclass(frozen=True)
class MergeDraft:
    region_id: str
    source_ids: tuple[str, str]
    # 打开时两边聊到了哪里。之后又变了，就不能拿旧的来融合
    revision: str
    options: list[Option]
    # 每个来源共几轮、模型读了几轮。本地摘录总是读全部
    turns: dict[str, tuple[int, int]]
    id: str = field(default_factory=lambda: str(uuid.uuid4()))


MergeDrafts = Drafts[MergeDraft]
