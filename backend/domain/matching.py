"""五维匹配。分值用于排序，不能由相似度推断方向或因果。"""

import math
from collections import Counter
from dataclasses import dataclass
from itertools import product
from typing import AbstractSet, Iterable, Literal, Mapping, Sequence

PairKey = tuple[str, str]
Template = Literal["general", "topic", "analogy"]
Vector = tuple[float, ...]
VectorEntry = tuple[str, Vector]  # 问答轮次、单位向量
VERSION = "dimensions-v1"
DIMS = ("T", "C", "M", "Q", "K")
WEIGHTS = (.25, .15, .25, .15, .20)
TOPIC = (.50, .30, .0, .0, .20)
# 五个分量只有 32 种缺失组合。大区域中同一组合会用到几十万次。
_WEIGHT = {
    flags: (math.fsum(w for w, present in zip(WEIGHTS, flags) if present),
            math.fsum(w for w, present in zip(TOPIC, flags) if present), sum(flags))
    for flags in product((False, True), repeat=5)
}


@dataclass(frozen=True, slots=True)
class MatchScore:
    values: tuple[float | None, ...]
    s: float | None
    s_topic: float | None
    x: float | None
    coverage_weight: float
    topic_weight: float
    cross: float | None = None

    @property
    def dimensions(self) -> dict[str, float | None]:
        return dict(zip(DIMS, self.values))

    def rank(self, template: Template) -> float | None:
        if template == "general":
            return self.s
        return self.x if template == "analogy" else self.s_topic


def match_score(
    topic: float | None, concepts: float | None, mechanism: float | None, questions: float | None,
    knowledge: float | None, cross: float | None = None,
) -> MatchScore:
    values = (topic, concepts, mechanism, questions, knowledge)
    for value in (*values, cross):
        if value is not None and (type(value) not in (float, int) or not 0 <= value <= 1):
            raise ValueError("维度分数必须为空或在 0 到 1 之间")
    flags = topic is not None, concepts is not None, mechanism is not None, questions is not None, knowledge is not None
    coverage, covered_topic, count = _WEIGHT[flags]
    filled = topic or 0., concepts or 0., mechanism or 0., questions or 0., knowledge or 0.
    enough = coverage >= .50 and count >= 2
    can_group = topic is not None and (concepts is not None or knowledge is not None)
    combined = min(1., _dot(filled, WEIGHTS) / coverage) if enough else None
    focused = min(1., _dot(filled, TOPIC) / covered_topic) if can_group else None
    analogy = mechanism * (1 - topic) if mechanism is not None and topic is not None else None
    return MatchScore(values, combined, focused, analogy, coverage, covered_topic, cross)


def concept_idf(documents: Iterable[AbstractSet[str]]) -> dict[str, float]:
    counts: Counter[str] = Counter()
    total = 0
    for concepts in documents:
        total += 1
        counts.update(concepts)
    return {term: 1 + math.log((total + 1) / (frequency + 1)) for term, frequency in counts.items()}


def weighted_jaccard(left: AbstractSet[str], right: AbstractSet[str], weights: Mapping[str, float]) -> float | None:
    common = left & right
    if not common:
        return 0. if left or right else None
    return math.fsum(weights[t] for t in common) / math.fsum(weights[t] for t in left | right)


def unit_vector(values: Sequence[float]) -> Vector:
    if not values or any(type(x) not in (int, float) or not math.isfinite(x) for x in values):
        raise ValueError("向量有无效分量")
    norm = math.hypot(*values)
    if not norm or not math.isfinite(norm):
        raise ValueError("向量长度无效")
    return tuple(x / norm for x in values)


def _fallback(left: Vector, right: Vector) -> float:
    return math.fsum(a * b for a, b in zip(left, right, strict=True))


_dot = getattr(math, "sumprod", _fallback)


def cosine(left: Vector, right: Vector) -> float:
    """输入由 unit_vector 一次性归一。长度不同会拒绝，不能截断后混用两个模型空间。"""
    return min(1., max(0., _dot(left, right)))


@dataclass(frozen=True, slots=True)
class Comparison:
    score: float | None
    matches: tuple[tuple[int, int], ...] = ()


def compare_vectors(
    left: Sequence[VectorEntry], right: Sequence[VectorEntry], *, independent: bool = False, strongest: bool = False,
) -> Comparison:
    if not left or not right:
        return Comparison(None)
    if len(left) == len(right) == 1:
        score = cosine(left[0][1], right[0][1])
        return Comparison(.8 * score if independent else score, ((0, 0),))

    rows, columns = [0.] * len(left), [0.] * len(right)
    best, first = -1., (0, 0)
    for i, (_, a) in enumerate(left):
        for j, (_, b) in enumerate(right):
            value = cosine(a, b)
            if value > best:
                best, first = value, (i, j)
            rows[i] = max(rows[i], value)
            columns[j] = max(columns[j], value)
    if strongest:
        return Comparison(best, (first,))
    if not independent:
        average = (math.fsum(rows) / len(rows) + math.fsum(columns) / len(columns)) / 2
        return Comparison(average, (first,))

    # 局部知识的第二次命中要从左右都不同的轮次里取。
    latter, second = 0., None
    for i, (turn, a) in enumerate(left):
        if turn == left[first[0]][0]:
            continue
        for j, (other, b) in enumerate(right):
            if other == right[first[1]][0]:
                continue
            value = cosine(a, b)
            if value > latter:
                latter, second = value, (i, j)
    return Comparison(.8 * best + .2 * latter, (first, second) if second else (first,))
