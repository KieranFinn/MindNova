"""灵感胶囊：不属于任何区域的独立会话。

它就是一个节点，只是归在一个并不存在的区域下面，所以提问、停止、重试都和普通节点一样；
放进区域时改一下归属，对话原样跟过去。区域列表里没有这个编号，旧版本打开也只是看不见它。
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.history import Step
from domain.message import Message
from domain.node import Node
from domain.operation import fingerprint_of

CAPSULES = "capsules"


def in_queue_order(capsules: list[Node]) -> list[Node]:
    """最近聊过或取回的排在前面。显示范围由界面决定。"""

    def active(node: Node) -> datetime:
        return max(node.created_at, node.last_active_at or node.created_at)

    return sorted(capsules, key=active, reverse=True)


# 收纳步骤序号是所属区域内可验证的凭证。被撤回的凭证不能用于新收纳。
@dataclass(frozen=True)
class Adoption:
    step_seq: int
    node_id: str
    region_id: str
    revision: str
    returned_by: str | None = None


class Adoptions(Protocol):
    async def matching(self, query: str) -> list[tuple[str, str | None]]: ...
    async def record(self, node: Node, revision: str) -> int: ...
    async def current(self, node: Node) -> Adoption | None: ...
    async def returned(self, request_id: str) -> Adoption | None: ...
    async def close(self, adoption: Adoption, request_id: str) -> None: ...
    async def in_use(self, region_id: str) -> bool: ...
    async def referenced(self, node: Node) -> bool: ...
    async def with_references(self, ids: list[str]) -> set[str]: ...


def conversation_revision(messages: list[Message]) -> str:
    return fingerprint_of({"messages": [
        (m.id, m.seq, m.role, m.status, m.content, m.request_id) for m in messages
    ]})


def return_blocker(adoption: Adoption, steps: list[Step], *, allow_continued: bool = False) -> str | None:
    """单看现状漏掉了收纳之后又删除的分支、卡片和来源。不能把被引用过的内容当作独立草稿。"""
    n = adoption.node_id
    valid = False
    for step in steps:
        if step.seq < adoption.step_seq:
            continue
        if step.seq == adoption.step_seq:
            valid = step.node_id == n and step.kind == "capsule" and not step.inferred
            continue
        data = step.data
        if step.node_id == n and step.kind in ("knowledge", "diagram"):
            source = "知识卡" if step.kind == "knowledge" else "静态图示"
            return f"收纳后曾生成{source}，需要保留区域来源，删除原内容也不会解除这条记录"
        if step.node_id == n and step.kind == "ask" and not allow_continued:
            return "收纳后已有新对话"
        if step.node_id == n and step.kind in ("capsule", "capsule_return", "delete"):
            return "收纳记录已经变化"
        if step.kind in ("branch", "extend") and n in (data.get("parent"), data.get("reference")):
            return "收纳后已从这里分支或延伸"
        if step.kind == "merge" and n in data.get("sources", []):
            return "收纳后已参与融合"
        relation = data.get("relation", {})
        if step.kind == "relation_save" and n in (relation.get("fromId"), relation.get("toId")):
            return "收纳后已保留过联系"
    return None if valid else "找不到可靠的收纳记录"
