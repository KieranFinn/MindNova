"""把一个区域整理成给模型看的“探索记录”。纯函数，不读库、不调模型。

报告要分析的是“怎么走到这里的”，所以快照里必须有路径树、分叉位置和提问先后，
而不只是一堆消息。能由程序算准的结构事实（层数、密集和稀疏的地方）也在这里算好，
不交给模型猜。
"""

from collections import defaultdict
from dataclasses import dataclass
from typing import Callable, Sequence

from domain.message import Message
from domain.figure_blocks import for_context
from domain.node import Node

# 放不下时逐级缩短每条消息；还放不下就按重要程度挑
SHORTEN_STEPS = (None, 1200, 600, 300, 160)
DENSE_ROUNDS = 3
MAX_HIGHLIGHTS = 5


@dataclass(frozen=True)
class RegionSnapshot:
    text: str
    aliases: dict[str, str]  # 短编号 m1 → 真实消息 ID
    stats: dict[str, object]


@dataclass(frozen=True)
class _Row:
    alias: str
    message: Message


def build_snapshot(
    nodes: Sequence[Node],
    messages: Sequence[Message],
    cost: Callable[[str], int],
    budget: int,
) -> RegionSnapshot:
    ordered = tree_order(nodes)
    # 编号按时间先后，模型从编号就能看出提问顺序
    timeline = sorted(messages, key=lambda m: (m.created_at, m.node_id, m.seq))
    rows = [_Row(f"m{index}", message) for index, message in enumerate(timeline, start=1)]
    alias_of = {row.message.id: row.alias for row in rows}
    header = _header(ordered, rows, alias_of)

    body, included, shortened = _fit_body(ordered, rows, cost, budget - cost(header))
    ids = [row.alias for row in rows if row.message.id in included]
    stats = _stats(ordered, rows)
    stats["coverage"] = {"included": len(ids), "total": len(rows), "shortened": shortened}
    note = "" if len(ids) == len(rows) and not shortened else (
        f"【说明】记录较长：共 {len(rows)} 条，这里给出 {len(ids)} 条，其中 {shortened} 条只有开头。\n"
    )
    text = f"SOURCE_IDS={','.join(ids)}\n{header}\n{note}【对话】\n{body}"
    # 路径树里会提到没放进来的分叉来源，它们也是真实消息，所以编号表保留全部
    return RegionSnapshot(text, {row.alias: row.message.id for row in rows}, stats)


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


def _rounds(rows: Sequence[_Row]) -> dict[str, int]:
    counts: defaultdict[str, int] = defaultdict(int)
    for row in rows:
        if row.message.role == "assistant":
            counts[row.message.node_id] += 1
    return counts


def _header(ordered: Sequence[Node], rows: Sequence[_Row], alias_of: dict[str, str]) -> str:
    rounds = _rounds(rows)
    titles = {node.id: node.title for node in ordered}
    lines = [
        f"【规模】{len(ordered)} 个节点，{sum(rounds.values())} 轮问答，最深 {max((n.depth for n in ordered), default=0)} 层。",
        "【路径树】",
    ]
    for index, node in enumerate(ordered, start=1):
        found = [alias_of[link.through] for link in node.sources if link.through in alias_of]
        origin = f"，从 {found[0]} 这条回答分叉" if len(found) == 1 else f"，由 {'、'.join(found)} 几条回答汇成" if found else ""
        origin += joined_from(node, titles)
        lines.append(f"{'  ' * node.depth}- n{index}「{node.title}」{rounds.get(node.id, 0)} 轮{origin}")
    return "\n".join(lines)


def joined_from(node: Node, titles: dict[str, str]) -> str:
    """不带对话的来处：由谁融合而来，参考了谁。已经删掉的不提。"""
    text = ""
    for kind, words in (("merge", "，由{}融合而来"), ("related", "，参考了{}")):
        names = "".join(f"「{titles[link.source_id]}」" for link in node.sources if link.kind == kind and link.source_id in titles)
        text += words.format(names) if names else ""
    return text


def _render(row: _Row, limit: int | None) -> tuple[str, bool]:
    content = for_context(row.message).content.strip()
    cut = limit is not None and len(content) > limit
    if cut:
        content = content[:limit] + "…"
    return f"[{row.alias}] {'问' if row.message.role == 'user' else '答'}：{content}", cut


def _fit_body(
    ordered: Sequence[Node], rows: Sequence[_Row], cost: Callable[[str], int], budget: int
) -> tuple[str, set[str], int]:
    for limit in SHORTEN_STEPS:
        body, shortened = _body(ordered, rows, limit)
        if cost(body) <= budget:
            return body, {row.message.id for row in rows}, shortened

    limit = SHORTEN_STEPS[-1]
    chosen: list[_Row] = []
    remaining = budget
    for row in _by_importance(ordered, rows):
        price = cost(_render(row, limit)[0]) + 1
        if price <= remaining:
            chosen.append(row)
            remaining -= price
    if not chosen:  # 预算小到一条都放不下时，至少留下最近一条
        chosen = [rows[-1]]
    body, shortened = _body(ordered, chosen, limit)
    return body, {row.message.id for row in chosen}, shortened


def _body(ordered: Sequence[Node], rows: Sequence[_Row], limit: int | None) -> tuple[str, int]:
    by_node: defaultdict[str, list[_Row]] = defaultdict(list)
    for row in rows:
        by_node[row.message.node_id].append(row)
    lines: list[str] = []
    shortened = 0
    for index, node in enumerate(ordered, start=1):
        own = sorted(by_node[node.id], key=lambda row: row.message.seq)
        if not own:
            continue
        lines.append(f"# n{index}「{node.title}」")
        for row in own:
            text, cut = _render(row, limit)
            shortened += cut
            lines.append(text)
    return "\n".join(lines), shortened


def _by_importance(ordered: Sequence[Node], rows: Sequence[_Row]) -> list[_Row]:
    """每个节点的第一问和最后一答最能说明路径，其次是其余提问，最后才是其余回答。"""
    by_node: defaultdict[str, list[_Row]] = defaultdict(list)
    for row in rows:
        by_node[row.message.node_id].append(row)
    first = [next((r for r in by_node[n.id] if r.message.role == "user"), None) for n in ordered]
    last = [next((r for r in reversed(by_node[n.id]) if r.message.role == "assistant"), None) for n in ordered]
    head = [row for row in (*first, *last) if row]
    seen = {row.alias for row in head}
    rest = [row for row in reversed(rows) if row.alias not in seen]
    return head + [r for r in rest if r.message.role == "user"] + [r for r in rest if r.message.role != "user"]


def _stats(ordered: Sequence[Node], rows: Sequence[_Row]) -> dict[str, object]:
    rounds = _rounds(rows)
    parents = {node.parent_id for node in ordered}

    def brief(node: Node) -> dict[str, object]:
        return {"node_id": node.id, "title": node.title, "rounds": rounds.get(node.id, 0)}

    dense = sorted(
        (node for node in ordered if rounds.get(node.id, 0) >= DENSE_ROUNDS),
        key=lambda node: -rounds[node.id],
    )
    sparse = [
        node for node in ordered
        if len(ordered) > 1 and node.id not in parents and rounds.get(node.id, 0) <= 1
    ]
    return {
        "nodes": len(ordered),
        "rounds": sum(rounds.values()),
        "max_depth": max((node.depth for node in ordered), default=0),
        "dense": [brief(node) for node in dense[:MAX_HIGHLIGHTS]],
        "sparse": [brief(node) for node in sparse[:MAX_HIGHLIGHTS]],
    }
