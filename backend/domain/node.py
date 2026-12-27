from dataclasses import dataclass, replace
from datetime import datetime
from typing import Literal

from domain.datetime_utils import utc_now
from domain.link import Link

TITLE_LIMIT = 20  # 新建和改名的上限
LEGACY_TITLE_LIMIT = 100  # V1 允许到 100 个字符，读旧数据时不能因此打不开
# 画在图谱的主图里，还是先放到旁边的独立区。只管放在哪，别的都不影响
Placement = Literal["main", "independent"]


def checked_title(title: str) -> str:
    """校验用户新输入的节点标题。"""
    cleaned = title.strip()
    if not cleaned:
        raise ValueError("标题不能为空")
    if len(cleaned) > TITLE_LIMIT:
        raise ValueError(f"标题最多 {TITLE_LIMIT} 个字")
    return cleaned


@dataclass(frozen=True)
class Node:
    id: str
    region_id: str
    # 归在谁名下。模型看得到谁、图上连着谁，看 sources
    parent_id: str | None
    title: str
    depth: int
    created_at: datetime
    fork_message_id: str | None = None
    legacy_unanchored: bool = False
    last_active_at: datetime | None = None
    virtual: bool = False
    suggested_question: str | None = None
    abstraction_reason: str | None = None
    sources: tuple[Link, ...] = ()
    # 由哪次融合长出来的
    merge_id: str | None = None
    # 正在参与哪次融合：只能看，消解了才能继续
    locked_by: str | None = None
    placement: Placement = "main"
    # 可识别的胶囊收纳步骤序号。单有一个无父节点的外形，不能证明是胶囊。
    adoption_version: int | None = None
    has_references: bool = False

    def __post_init__(self):
        if not self.id or not self.id.strip():
            raise ValueError("Node id cannot be empty")
        if not self.region_id or not self.region_id.strip():
            raise ValueError("Node must belong to a region")
        if not self.title or not self.title.strip():
            raise ValueError("标题不能为空")
        if len(self.title.strip()) > LEGACY_TITLE_LIMIT:
            raise ValueError(f"标题最多 {LEGACY_TITLE_LIMIT} 个字")
        if self.depth < 0:
            raise ValueError("Node depth cannot be negative")
        if self.parent_id is None and self.depth != 0:
            raise ValueError("Root node must have depth 0")
        if self.parent_id is not None and self.depth <= 0:
            raise ValueError("Child node must have depth > 0")
        if self.parent_id is None and self.fork_message_id is not None:
            raise ValueError("Root node cannot have a fork anchor")
        if self.virtual and (not self.parent_id or self.fork_message_id or not self.suggested_question):
            raise ValueError("待探索的主题需要父节点和预设提问，不能有分叉回答")
        if self.parent_id and all(link.source_id != self.parent_id for link in self.sources):
            # 有上级就一定有一条从上级来的线。新建时在这里带上，读到缺线的旧数据也在这里补上
            object.__setattr__(self, "sources", (self._birth(self.parent_id), *self.sources))

    def _birth(self, parent_id: str) -> Link:
        through = None if self.legacy_unanchored else self.fork_message_id
        return Link(parent_id, self.id, "lift" if self.virtual else "branch", through)

    @staticmethod
    def create_root(node_id: str, region_id: str, title: str = "Root") -> "Node":
        return Node(
            id=node_id,
            region_id=region_id,
            parent_id=None,
            title=title.strip(),
            depth=0,
            created_at=utc_now(),
        )

    def rename(self, new_title: str) -> "Node":
        return replace(self, title=checked_title(new_title))

    def suggest_child(self, node_id: str, title: str, question: str) -> "Node":
        return Node(
            id=node_id, region_id=self.region_id, parent_id=self.id,
            title=checked_title(title), depth=self.depth + 1, created_at=utc_now(),
            virtual=True, suggested_question=question,
        )
