"""只从有效的包含边选择展示父主题。候选成环时做最大权有向树，不修改真实归属。"""
import heapq
import math
from dataclasses import dataclass
from typing import Iterable

from domain.graph_view import Parent


class Circle(ValueError):
    def __init__(self, path: list[str]):
        at = path.index(min(path))
        self.path = [*path[at:], *path[:at], path[at]]
        super().__init__("会形成一圈：" + " → ".join(self.path))


def _cycle(parents: dict) -> list:
    """每个点至多有一个父节点。沿入边取出环，再按箭头方向返回。"""
    done = set()
    for key in sorted(parents):
        path = {}
        while key in parents and key not in done:
            if key in path:
                return list(reversed(list(path)[path[key]:]))
            path[key] = len(path)
            key = parents[key]
        done.update(path)
    return []


def study_order(nodes: Iterable[str], arrows: Iterable[tuple[str, str]]) -> list[str]:
    """学习路径只传入前置关系。卡住时从未完成的子图里找一条实际冲突路径。"""
    after = {key: [] for key in nodes}
    before = {key: set() for key in after}
    for a, b in sorted(set(arrows)):
        if a not in after or b not in after:
            raise ValueError("有节点已不在当前范围")
        after[a].append(b)
        before[b].add(a)
    ready = [key for key in before if not before[key]]
    heapq.heapify(ready)
    result = []
    while ready:
        key = heapq.heappop(ready)
        result.append(key)
        for child in after[key]:
            before[child].remove(key)
            if not before[child]:
                heapq.heappush(ready, child)
    if len(result) < len(after):
        raise Circle(_cycle({key: min(items) for key, items in before.items() if items}))
    return result


def classify(
    nodes: set[str], arrows: list[tuple[str, str, str]], similarities: dict[str, float] | None = None,
) -> list[Parent]:
    """逆拓扑顺序汇总可达节点。先经过较近的后代，已可达的就不是直接上位。"""
    order = study_order(nodes, [(a, b) for _, a, b in arrows])
    indices = {key: i for i, key in enumerate(order)}
    outgoing: dict[str, list[tuple[str, str]]] = {key: [] for key in nodes}
    for edge, a, b in arrows:
        outgoing[a].append((edge, b))
    reach: dict[str, int] = {}
    choices = []
    for a in reversed(order):
        seen = 0
        for edge, b in sorted(outgoing[a], key=lambda pair: indices[pair[1]]):
            bit = 1 << indices[b]
            direct = not (seen & bit)
            seen |= bit | reach[b]
            similarity = (similarities or {}).get(edge)
            base = .50 + .30 * int(direct)
            score = base / .80 if similarity is None else base + .20 * similarity
            choices.append(Parent(edge, a, b, round(score, 12), direct, similarity))
        reach[a] = seen
    return sorted(choices, key=lambda edge: edge.id)


@dataclass(frozen=True)
class _Arc:
    a: int
    b: int
    weight: float
    key: str


def _edmonds(arcs: list[_Arc], size: int) -> set[str]:
    """Chu–Liu/Edmonds。用栈记住每次收缩，深层嵌套也不依赖递归栈。"""
    stack = []
    while True:
        chosen: dict[int, _Arc] = {}
        for edge in arcs:  # arcs 已按上次选择、关系编号排好
            if edge.b not in chosen or edge.weight > chosen[edge.b].weight:
                chosen[edge.b] = edge
        cycle = set(_cycle({key: arc.a for key, arc in chosen.items()}))
        if not cycle:
            result = {edge.key for edge in chosen.values()}
            break
        # 环外接入 b 时会替掉 b 原先的入边。环内原有权重之和与接入点无关。
        size += 1
        entering = {}
        reduced = []
        for edge in arcs:
            a, b = edge.a, edge.b
            if a in cycle and b in cycle:
                continue
            if b in cycle:
                entering[edge.key] = b
                reduced.append(_Arc(a, size, edge.weight - chosen[b].weight, edge.key))
            elif a in cycle:
                reduced.append(_Arc(size, b, edge.weight, edge.key))
            else:
                reduced.append(edge)
        stack.append(({v: chosen[v].key for v in cycle}, entering))
        arcs = reduced
    while stack:
        inside, entering = stack.pop()
        entry = next(entering[key] for key in result if key in entering)
        result.update(key for vertex, key in inside.items() if vertex != entry)
    return result


def choose_parents(
    nodes: Iterable[str], options: Iterable[Parent], threshold: float = .65,
    pinned: dict[str, str | None] | None = None, previous: set[str] | None = None,
) -> list[Parent]:
    keys = sorted(set(nodes))
    indices = {key: pos for pos, key in enumerate(keys)}
    if not math.isfinite(threshold) or not 0 <= threshold <= 1:
        raise ValueError("独立成根的阈值要在 0 和 1 之间")
    fixed = pinned or {}
    if not fixed.keys() <= indices.keys():
        raise ValueError("有固定的节点已不在当前范围")
    cycle = _cycle({key: parent for key, parent in fixed.items() if parent is not None})
    if cycle:
        raise Circle(cycle)
    # 确定的同分次序也用于收缩后的边。虚拟根只在这里出现。
    items = sorted(options, key=lambda edge: (edge.id not in (previous or set()), edge.id))
    arcs = []
    for edge in items:
        if edge.parent not in indices or edge.child not in indices or edge.parent == edge.child:
            raise ValueError("请检查父主题的两端")
        if not math.isfinite(edge.score) or not 0 <= edge.score <= 1:
            raise ValueError("层级得分必须在 0 和 1 之间")
        if edge.child in fixed:
            if fixed[edge.child] != edge.parent:
                continue
        elif edge.score <= threshold:
            continue
        arcs.append(_Arc(indices[edge.parent], indices[edge.child], edge.score, edge.id))
    available = {edge.b for edge in arcs}
    for key, pos in indices.items():
        if fixed.get(key) is not None:
            if pos not in available:
                raise ValueError("固定的父主题没有有效的包含关系，请重新选择")
        else:
            arcs.append(_Arc(-1, pos, threshold, f"\0root{pos}"))
    selected = _edmonds(arcs, len(keys))
    return sorted((item for item in items if item.id in selected), key=lambda edge: edge.child)
