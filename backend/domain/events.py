"""领域事件。约束：每个事件都必须有消费者，在 app/deps.py 里订阅（scripts/check_rules.py 会检查）。"""

from dataclasses import dataclass


@dataclass(frozen=True)
class RegionCreated:
    """当一个新的 Region 被创建时发布。"""

    region_id: str
    root_node_id: str


@dataclass(frozen=True)
class MessageAppended:
    """当某个 Node 下新增一条完整回答时发布。"""

    node_id: str
    message_id: str
