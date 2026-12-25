"""从全区域里找出值得放在一起看的节点。只比原话用了哪些相同的词，不调模型。

比的是一句对一句，推荐的是节点。分数只用来排先后，不是可信度。
"""

from bisect import bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass
from math import log, sqrt
from typing import Callable, Iterable, Mapping, Sequence

from domain.evidence import Fragment, flatten

NEIGHBOURS = 8
FIRST, SECOND = 0.8, 0.2
# 词的权重换成整数再累加，先加谁后加谁结果都一样，同分才排得稳
_SCALE = 1 << 30
# 累加时把“共有几个词”记在高位，权重记在低位，一次加法两样都有了
_ONE = 1 << 56
ENOUGH = 2
# 显示共有的词时，去掉粘在头尾的虚字
_LOOSE = "会能要再还可"


def _worth(term: str) -> int:
    """只共有一个两字词，多半是宽泛的词撞上了，不算线索。三个字以上的说法、英文词，一个就够。"""
    return ENOUGH if len(term) > 2 else 1


class Stopped(Exception):
    """用户不等了。"""


@dataclass(frozen=True)
class Match:
    score: float
    left: Fragment
    right: Fragment


@dataclass(frozen=True)
class Pair:
    left_id: str
    right_id: str
    score: float
    matches: tuple[Match, ...]  # 最多两处，来自不同的问答

    def seen_from(self, node_id: str) -> "Pair":
        if node_id != self.right_id:
            return self
        return Pair(self.right_id, self.left_id, self.score,
                    tuple(Match(item.score, item.right, item.left) for item in self.matches))


class RelationIndex:
    def __init__(self, nodes: Mapping[str, Sequence[Fragment]], apart: Callable[[str, str], bool] = lambda a, b: True):
        """apart 说两个节点要不要比：本来就在同一条路上的，不用再推荐。"""
        present = {key: sorted(nodes[key], key=lambda item: (item.seq, item.start)) for key in sorted(nodes) if nodes[key]}
        self.apart = apart
        self.fragments: list[Fragment] = []
        # 每个节点的句子连着放，记下从哪到哪
        self.spans: dict[str, range] = {}
        for key, items in present.items():
            self.spans[key] = range(len(self.fragments), len(self.fragments) + len(items))
            self.fragments += items
        spread = Counter(term for items in present.values() for term in {term for item in items for term in item.terms})
        # 出现在越少节点里的词越能说明问题。同一个词在长对话里说很多遍，也只算这个节点一次
        self.weight = {term: round((1 + log((len(present) + 1) / (count + 1))) ** 2 * _SCALE) for term, count in spread.items()}
        # 一次加法记两样，见 _ONE
        self.packed = {term: weight + _worth(term) * _ONE for term, weight in self.weight.items()}
        self.length = [sum(self.weight[term] for term in item.terms) for item in self.fragments]
        self.postings = self._postings(range(len(self.fragments)))
        self.within: dict[str, dict[str, list[int]]] = {}

    def _postings(self, indexes: Iterable[int]) -> dict[str, list[int]]:
        """哪个词出现在哪几句里。"""
        result: defaultdict[str, list[int]] = defaultdict(list)
        for index in indexes:
            for term in self.fragments[index].terms:
                result[term].append(index)
        return result

    def _sharing(self, index: int, postings: Mapping[str, list[int]], after: int = -1) -> Iterable[tuple[int, int]]:
        """和这一句共有的词够多的句子，以及共有的词一共多重。只看排在 after 后面的。"""
        shared: defaultdict[int, int] = defaultdict(int)
        for term in self.fragments[index].terms:
            packed = self.packed[term]
            places = postings.get(term, [])
            for other in places[bisect_right(places, after):]:
                shared[other] += packed
        return ((other, packed % _ONE) for other, packed in shared.items() if packed >= ENOUGH * _ONE)

    def _similarity(self, dot: int, left: int, right: int) -> float:
        return round(dot / sqrt(self.length[left] * self.length[right]), 12)

    def related(self, focus: str | None = None, stop: Callable[[], bool] = lambda: False) -> list[Pair]:
        """每个节点挑出最像的几个，合在一起按分数排。给了 focus 就只看和它有关的。"""
        best = self._best_matches(focus, stop)
        around: defaultdict[str, list[tuple[str, str]]] = defaultdict(list)
        for key in best:
            for node_id in key:
                if focus is None or node_id == focus:
                    around[node_id].append(key)
        scored: dict[tuple[str, str], Pair] = {}
        chosen: set[tuple[str, str]] = set()
        for node_id, keys in around.items():
            if stop():
                raise Stopped
            chosen.update(self._nearest(node_id, keys, best, scored))
        return sorted((scored[key] for key in chosen), key=lambda pair: (-pair.score, pair.left_id, pair.right_id))

    def _best_matches(self, focus: str | None, stop: Callable[[], bool]) -> dict[tuple[str, str], Match]:
        best: dict[tuple[str, str], tuple[float, int, int]] = {}
        node_of = [item.node_id for item in self.fragments]
        short = [1 / sqrt(length) for length in self.length]
        for index, node_id in enumerate(node_of):
            if focus is not None and node_id != focus:
                continue
            if stop():
                raise Stopped
            # 看整个区域时，每一对只从前面那个算一次
            for other, dot in self._sharing(index, self.postings, index if focus is None else -1):
                if node_of[other] == node_id:
                    continue
                low, high = (index, other) if index < other else (other, index)
                key = (node_of[low], node_of[high])
                known = best.get(key)
                # 明显不如已有的，不必算仔细
                if known and dot * short[low] * short[high] < -known[0] - 1e-9:
                    continue
                found = (-self._similarity(dot, low, high), low, high)
                if known is None or found < known:
                    best[key] = found
        return {
            key: Match(-score, self.fragments[low], self.fragments[high])
            for key, (score, low, high) in best.items() if self.apart(*key)
        }

    def _nearest(
        self, node_id: str, keys: list[tuple[str, str]], best: dict[tuple[str, str], Match], scored: dict[tuple[str, str], Pair],
    ) -> list[tuple[str, str]]:
        """总分不会超过第一处的分数，所以从第一处最高的往下看，后面的都追不上了就停。"""
        rank = lambda key: (-scored[key].score, key[1] if key[0] == node_id else key[0])  # noqa: E731
        top: list[tuple[str, str]] = []
        for key in sorted(keys, key=lambda key: -best[key].score):
            if len(top) == NEIGHBOURS and best[key].score < scored[top[-1]].score:
                break
            if key not in scored:
                scored[key] = self._score(key, best[key])
            top = sorted([*top, key], key=rank)[:NEIGHBOURS]
        return top

    def _score(self, key: tuple[str, str], first: Match) -> Pair:
        """第二处要来自别的问答，两边都是，才算又一次独立的印证。"""
        left_id, right_id = key
        right = self.within.get(right_id) or self.within.setdefault(right_id, self._postings(self.spans[right_id]))
        best: tuple[float, int, int] | None = None
        for index in self.spans[left_id]:
            if self.fragments[index].turn_id == first.left.turn_id:
                continue
            for other, dot in self._sharing(index, right):
                if self.fragments[other].turn_id == first.right.turn_id:
                    continue
                found = (-self._similarity(dot, index, other), index, other)
                if best is None or found < best:
                    best = found
        if best is None:
            return Pair(*key, FIRST * first.score, (first,))
        second = Match(-best[0], self.fragments[best[1]], self.fragments[best[2]])
        return Pair(*key, FIRST * first.score + SECOND * second.score, (first, second))

    def shared_words(self, match: Match, left: str, right: str, limit: int = 3) -> tuple[list[str], tuple[int, int], tuple[int, int]]:
        """两句原话共有的词，贡献大的在前；以及它们在两句里各占哪一段。left、right 是这两句的原文。"""
        terms = match.left.terms & match.right.terms
        left_flat, left_at = flatten(left)
        right_flat, right_at = flatten(right)
        words: dict[str, int] = {}
        for start, end in _covered(left_flat, terms):
            phrase = left_flat[start:end]
            inside = [term for term in terms if term in phrase]
            # 相邻的两字词连成一个完整的说法；另一句里不是这么连的，就退回最长的那个词
            word = phrase if phrase in right_flat else max(inside, key=lambda term: (len(term), self.weight[term], term))
            word = word.strip(_LOOSE) if len(word.strip(_LOOSE)) > 1 else word
            words[word] = max(words.get(word, 0), sum(self.weight[term] for term in inside))
        ranked = sorted(words, key=lambda word: (-words[word], word))[:limit]
        return ranked, _reach(left_flat, left_at, terms), _reach(right_flat, right_at, terms)


def _covered(text: str, terms: Iterable[str]) -> list[tuple[int, int]]:
    spots = sorted((at, at + len(term)) for term in terms for at in _find(text, term))
    merged: list[tuple[int, int]] = []
    for start, end in spots:
        if merged and start < merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


def _find(text: str, term: str) -> Iterable[int]:
    at = text.find(term)
    while at >= 0:
        yield at
        at = text.find(term, at + 1)


def _reach(text: str, origin: list[int], terms: Iterable[str]) -> tuple[int, int]:
    spans = _covered(text, terms)
    return origin[spans[0][0]], origin[max(end for _, end in spans) - 1] + 1
