"""每个节点各渠道先取八个邻居，合并后再限额。最后取双向并集。"""

from bisect import insort
from collections import defaultdict
from dataclasses import dataclass
from typing import Iterable, Mapping

from domain.matching import DIMS, MatchScore, PairKey, Template
from domain.relation_search import NEIGHBOURS


def reciprocal_rank(*routes: Mapping[PairKey, float]) -> dict[PairKey, float]:
    """E2 对照实验。同一对从两个方向入选时取较高的融合分。"""
    points: dict[str, dict[PairKey, float]] = defaultdict(lambda: defaultdict(float))
    for channel in routes:
        around: dict[str, list[tuple[float, PairKey]]] = defaultdict(list)
        for pair, score in channel.items():
            if score > 0:
                for node in pair:
                    around[node].append((-score, pair))
        for node, ranking in around.items():
            for rank, (_, pair) in enumerate(sorted(ranking)[:NEIGHBOURS], start=1):
                points[node][pair] += 1 / (60 + rank)
    result: dict[PairKey, float] = {}
    for totals in points.values():
        for pair in sorted(totals, key=lambda p: (-totals[p], p))[:NEIGHBOURS]:
            result[pair] = max(result.get(pair, 0), totals[pair])
    return result


@dataclass(frozen=True, slots=True)
class Pick:
    pair: PairKey
    score: MatchScore
    channels: tuple[str, ...]
    rank_score: float
    fallback: bool


@dataclass(slots=True)
class _Entry:
    pair: PairKey
    score: MatchScore
    local: float

    def order(self, template: Template) -> tuple[bool, float, PairKey]:
        value = self.score.rank(template)
        return value is None, -(self.local if value is None else value), self.pair


def _insert(bucket: list[tuple[float, PairKey, _Entry]], value: float, row: _Entry) -> None:
    # 每个小队列最多八项，避免为整个区域保存 N² 份候选和出处。
    key = -value, row.pair
    if len(bucket) == NEIGHBOURS and bucket[-1][:2] <= key:
        return
    insort(bucket, (-value, row.pair, row))
    del bucket[NEIGHBOURS:]


def candidates(
    scores: Iterable[tuple[PairKey, MatchScore]], local: Mapping[PairKey, float], template: Template,
) -> list[Pick]:
    pool: dict[str, dict[str, list[tuple[float, PairKey, _Entry]]]] = defaultdict(lambda: defaultdict(list))
    for pair, score in scores:
        row = _Entry(pair, score, local.get(pair, 0))
        # X 单独召回，避免同领域的一大批高分候选挤掉跨领域线索。
        for channel, value in zip((*DIMS, "cross", "X", "terms"), (*score.values, score.cross, score.x, row.local)):
            if value is not None and value > 0:
                for node in pair:
                    _insert(pool[node][channel], value, row)

    picked: dict[PairKey, _Entry] = {}
    channels: dict[PairKey, set[str]] = defaultdict(set)
    for local_pool in pool.values():
        rows: dict[PairKey, _Entry] = {}
        for channel, bucket in local_pool.items():
            for _, pair, row in bucket:
                channels[pair].add(channel)
                value = row.score.rank(template)
                if (value is not None and value > 0) or (value is None and row.local > 0):
                    rows[pair] = row
        reserved: dict[PairKey, _Entry] = {}
        if template == "general":
            for extra in ("X", "cross"):
                for _, pair, row in local_pool.get(extra, []):
                    if pair in rows and row.score.s is not None:
                        reserved[pair] = row
                        break
        chosen = list(reserved.values())
        ranking = sorted((row for k, row in rows.items() if k not in reserved), key=lambda r: r.order(template))
        chosen.extend(ranking[:NEIGHBOURS - len(chosen)])
        picked.update((row.pair, row) for row in chosen)
    return [
        Pick(row.pair, row.score, tuple(sorted(channels[row.pair])), -row.order(template)[1], row.order(template)[0])
        for row in sorted(picked.values(), key=lambda row: row.order(template))
    ]
