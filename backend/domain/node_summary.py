from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True)
class NodeSummary:
    id: str
    node_id: str
    content: str
    message_count: int
    created_at: datetime
    through_seq: int = 0

    def __post_init__(self):
        if not self.id or not self.id.strip():
            raise ValueError("NodeSummary id cannot be empty")
        if not self.node_id or not self.node_id.strip():
            raise ValueError("NodeSummary must belong to a node")
        if not self.content or not self.content.strip():
            raise ValueError("NodeSummary content cannot be empty")
        if self.message_count < 0:
            raise ValueError("NodeSummary message_count cannot be negative")
        if self.through_seq < 0:
            raise ValueError("NodeSummary through_seq cannot be negative")
