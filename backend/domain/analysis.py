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
class KnowledgeCard:
    id: str
    region_id: str
    node_id: str
    source_message_id: str
    content: str
    normalized_content: str
    created_at: datetime


@dataclass(frozen=True)
class BigBangReport:
    id: str
    region_id: str
    content: dict[str, Any]
    stale: bool
    created_at: datetime
