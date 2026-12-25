"""线：一个节点从哪儿来、和谁有关。

以前只有“父节点”一个字段，它一个人决定三件事：模型看得到谁的对话、图上接在谁下面、删的时候跟着谁走。
现在线管前两件，parent_id 只剩一个意思：这个节点归在谁名下。
一个节点可以有好几条线，所以能从两段对话汇成一个，也能只是互相有关。
"""

from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from domain.node import Node

# branch 从一句回答分出来；lift 抽象时归到上层；merge 几段对话汇过来；related 只是有关
LinkKind = Literal["branch", "lift", "merge", "related"]


@dataclass(frozen=True)
class Link:
    source_id: str
    target_id: str
    kind: LinkKind
    # 目标看得到来处的对话，截止到这条回答。空就是看不到：抽象和有关默认都看不到
    through: str | None = None

    def __post_init__(self):
        if self.source_id == self.target_id:
            raise ValueError("节点不能连到自己")


def visible_sources(nodes: dict[str, "Node"], target_id: str) -> list[tuple["Node", frozenset[str] | None]]:
    """目标看得到哪些节点，各看到哪几句为止。来处总排在前面，目标自己在最后（看得到全部，记成空）。

    几条路绕回同一个节点时只出现一次，各条路看到的那几句都记着，由调用方取最靠后的。
    """
    anchors: dict[str, set[str]] = {}
    ordered: list[str] = []
    walking: set[str] = set()

    def visit(node_id: str) -> None:
        if node_id in walking:
            raise ValueError("Node ancestry contains a cycle")
        if node_id in ordered:
            return
        if node_id not in nodes:
            raise ValueError("Node ancestry is incomplete")
        walking.add(node_id)
        for link in nodes[node_id].sources:
            if link.through:
                visit(link.source_id)
                anchors.setdefault(link.source_id, set()).add(link.through)
        walking.remove(node_id)
        ordered.append(node_id)

    visit(target_id)
    return [(nodes[key], None if key == target_id else frozenset(anchors[key])) for key in ordered]
