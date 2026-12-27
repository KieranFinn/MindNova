"""平均连接聚类。未比较的节点对保持未知，不用一个虚构的距离填空。"""
import heapq
import math
from dataclasses import dataclass
from typing import Iterable

from domain.graph_view import TopicGroup

Cluster = tuple[str, ...]


@dataclass(frozen=True)
class Join:
    left: Cluster
    right: Cluster
    distance: float
    depth: int


@dataclass(frozen=True)
class Clustering:
    clusters: list[Cluster]
    steps: list[Join]
    missing: int


def agglomerate(
    nodes: Iterable[str], distances: dict[tuple[str, str], float], threshold: float, max_depth: int = 1000,
    initial: list[Cluster] | None = None,
) -> Clustering:
    keys = sorted(set(nodes))
    if not 0 <= threshold <= 1 or max_depth < 1:
        raise ValueError("请检查合并阈值和层数")
    pieces = initial or [(key,) for key in keys]
    if sorted(leaf for group in pieces for leaf in group) != keys:
        raise ValueError("每个节点要恰好出现一次")
    pool = {tuple(sorted(group)): 0 for group in pieces}
    values = {tuple(sorted(pair)): value for pair, value in distances.items()}
    if any(not math.isfinite(value) or not 0 <= value <= 1 for value in values.values()):
        raise ValueError("主题距离须在 0 和 1 之间")
    known: dict[tuple[Cluster, Cluster], float] = {}
    queue = []
    missing = 0

    def add(a: Cluster, b: Cluster, distance: float) -> None:
        left, right = sorted((a, b))
        known[left, right] = distance
        if distance <= threshold and max(pool[a], pool[b]) < max_depth:
            heapq.heappush(queue, (distance, left, right))

    for i, a in enumerate(pieces):
        for b in pieces[i+1:]:
            cross = [values.get(tuple(sorted((x, y)))) for x in a for y in b]
            if None in cross:
                missing += cross.count(None)
            else:
                add(tuple(sorted(a)), tuple(sorted(b)), sum(cross) / len(cross))
    steps = []
    while queue:
        distance, a, b = heapq.heappop(queue)
        if a not in pool or b not in pool:
            continue
        joined = tuple(sorted(a + b))
        depth = 1 + max(pool.pop(a), pool.pop(b))
        steps.append(Join(a, b, distance, depth))
        pool[joined] = depth
        for c in pool:
            if c == joined:
                continue
            left = known.pop(tuple(sorted((a, c))), None)
            right = known.pop(tuple(sorted((b, c))), None)
            if left is not None and right is not None:
                add(joined, c, (len(a) * left + len(b) * right) / len(joined))
    return Clustering(sorted(pool), steps, missing)


def validate_groups(groups: list[TopicGroup], nodes: set[str]) -> None:
    mapping = {group.id: group for group in groups}
    if len(mapping) != len(groups) or mapping.keys() & nodes:
        raise ValueError("分组编号不能重复，也不能与节点相同")
    owned = {}
    for group in groups:
        if not 1 <= len(group.name.strip()) <= 40 or not 1 <= len(group.id) <= 64:
            raise ValueError("分组需要一个不超过 40 字的名称和独立编号")
        if len(group.members) < 2:
            raise ValueError("一个主题组至少要有两个成员")
        for item in group.members:
            if item not in mapping and item not in nodes:
                raise ValueError("只能选择当前区域的正式节点或已有的下级组")
            if item in owned:
                raise ValueError("一个成员只能在一组里，请先从原来的组移出")
            owned[item] = group.id
    for key in mapping:
        seen = set()
        while key in owned:
            if key in seen:
                raise ValueError("分组不能直接或间接包含自己")
            seen.add(key)
            if len(seen) >= 8:
                raise ValueError("分组最多嵌套八层，请拆成几个主题")
            key = owned[key]
