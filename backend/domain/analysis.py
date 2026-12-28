from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True)
class LayoutPosition:
    region_id: str
    node_id: str
    x: float
    y: float


@dataclass(frozen=True)
class NodeStats:
    """节点的密度：完成了几轮问答、沉淀了几张知识卡。"""

    rounds: int = 0
    knowledge: int = 0


@dataclass(frozen=True)
class KnowledgeCard:
    id: str
    region_id: str
    node_id: str
    source_message_id: str
    content: str
    normalized_content: str
    created_at: datetime
    version: int = 1
    locked: bool = False


@dataclass(frozen=True)
class BigBangReport:
    id: str
    region_id: str
    content: dict[str, Any]
    stale: bool
    created_at: datetime
