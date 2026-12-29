"""区域导出的树顺序和节点来源。"""

from collections import defaultdict
from typing import Sequence

from domain.node import Node


def tree_order(nodes: Sequence[Node]) -> list[Node]:
    """深度优先：父节点后面紧跟它的整棵子树，读起来就是一条条路径。"""
    children: defaultdict[str | None, list[Node]] = defaultdict(list)
    known = {node.id for node in nodes}
    for node in sorted(nodes, key=lambda item: (item.created_at, item.id)):
        children[node.parent_id if node.parent_id in known else None].append(node)
    result: list[Node] = []
    pending = list(reversed(children[None]))
    while pending:
        node = pending.pop()
        result.append(node)
        pending.extend(reversed(children[node.id]))
    return result


def joined_from(node: Node, titles: dict[str, str]) -> str:
    """不带对话的来处：由谁融合而来，参考了谁。已经删掉的不提。"""
    text = ""
    for kind, words in (("merge", "，由{}融合而来"), ("related", "，参考了{}")):
        names = "".join(f"「{titles[link.source_id]}」" for link in node.sources if link.kind == kind and link.source_id in titles)
        text += words.format(names) if names else ""
    return text
