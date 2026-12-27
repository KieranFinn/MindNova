"""从本节点的问答摘出五维比较材料，所有维度都能回到原文位置。"""

import re
from dataclasses import dataclass
from itertools import combinations
from typing import Callable, Iterable, Mapping, Sequence

from domain.evidence import Fragment, flatten
from domain.knowledge_search import extract_keywords
from domain.matching import (
    MatchScore, PairKey, Vector, VectorEntry, compare_vectors, concept_idf, cosine, match_score, weighted_jaccard,
)
from domain.message import Message
from domain.relation_search import Stopped

_MECHANISM = re.compile(
    r"通过|根据|依据|调节|调整|控制|输入|输出|反馈|更新|每次|当.+时|引起|引发|导致|使得|反复|沿着?|逐[步渐]|先.+再|"
    r"\b(?:when|via|through|using|step|update|adjust|feedback|causes?|leads? to)\b", re.I,
)
_PREREQUISITE = re.compile(r"依赖|基础是|先修|前置|前提|首先|先要|先学|需要先|\b(?:requires?|prerequisites?|depends on)\b", re.I)
_POLITE = re.compile(r"^(?:(?:请问|你好|您好|谢谢|麻烦|请帮我|能否|请你|请|hello|please)\s*[，,。！!]?\s*)+", re.I)
_CONCEPTS = re.compile(r"[a-z0-9]+(?:[_-][a-z0-9]+)*|[\u3400-\u4dbf\u4e00-\u9fff]+")
_SPLIT = re.compile(r"为什么|怎么办|什么|如何|怎样|能否|可以|需要|通过|根据|导致|使得|作为|以及|是否|这个|那些|如果|[的是和与给在]")
_QUESTION = re.compile(r"[?？]|什么|怎么|为何|为什么|如何|是否|怎样")
_LONG_QUOTE = re.compile(r"「[^」]{40,}」|“[^”]{40,}”|\"[^\"]{40,}\"")


@dataclass(frozen=True, slots=True)
class Material:
    fragment: Fragment
    text: str


@dataclass(frozen=True, slots=True)
class Features:
    """P 只用于跨渠道的前置概念检索，不作为第六个维度。"""

    items: dict[str, list[Material]]
    concepts: dict[str, Fragment]


def concepts_of(text: str) -> set[str]:
    """按完整词、短语或带标识符的词条计数，不把相邻双字都当作概念。"""
    words = _CONCEPTS.findall(flatten(text)[0])
    terms = {part for word in words for part in _SPLIT.split(word) if 2 <= len(part) <= 48 and not part.isdecimal()}
    return {term for term in terms if term in extract_keywords(term) or len(term) > 8}


def features_of(title: str, fragments: Sequence[Fragment], messages: Mapping[str, Message]) -> Features:
    items: dict[str, list[Material]] = {k: [] for k in ("T", "M", "Q", "K", "P")}
    concepts: dict[str, Fragment] = {}
    seen: set[tuple[str, str]] = set()

    def add(channel: str, fragment: Fragment, text: str) -> None:
        key = channel, " ".join(text.split()).casefold()
        if key not in seen and key[1]:
            seen.add(key)
            items[channel].append(Material(fragment, text))

    for piece in sorted(fragments, key=lambda item: (item.seq, item.start)):
        message = messages[piece.message_id]
        start = message.content.rfind("\n", 0, piece.start) + 1
        if message.content[start:piece.start].lstrip().startswith(">"):
            continue
        original = message.content[piece.start:piece.end]
        text = _POLITE.sub("", _LONG_QUOTE.sub("", original)).strip()
        if not text or not text.strip("，。！？；!?.,;- "):
            continue
        for term in concepts_of(text):
            concepts.setdefault(term, piece)
        if message.role == "user":
            add("T", piece, f"{title}\n{text}")
            add("Q", piece, text)
        if _MECHANISM.search(text):
            add("M", piece, text)
        if _PREREQUISITE.search(text):
            add("P", piece, text)
        if not _QUESTION.search(text):
            add("K", piece, text)

    return Features(items, concepts)


def vector_texts(features: Mapping[str, Features]) -> list[str]:
    return list(dict.fromkeys(
        source.text for key in sorted(features) for items in features[key].items.values() for source in items
    ))


Proof = tuple[tuple[Fragment, Fragment], ...]
Directions = dict[str, Proof]


class Measures:
    """同一次比较使用同一份词权重和同一模型空间。只为将展示的结果保留证据。"""

    def __init__(self, features: Mapping[str, Features], vectors: Mapping[str, Vector]):
        self.features = features
        # 按有合格片段的节点计算 IDF。空节点不会改变其余节点彼此的分数。
        self.weights = concept_idf(profile.concepts.keys() for profile in features.values()
                                   if profile.concepts or any(profile.items.values()))
        self.entries: dict[str, dict[str, list[VectorEntry]]] = {
            key: {
                dim: [(m.fragment.turn_id, vectors[m.text]) for m in items] if vectors else []
                for dim, items in profile.items.items()
            }
            for key, profile in features.items()
        }

    def all_pairs(
        self, apart: Callable[[str, str], bool] = lambda _a, _b: True, stop: Callable[[], bool] = lambda: False,
    ) -> Iterable[tuple[PairKey, MatchScore]]:
        for pair in combinations(sorted(self.features), 2):
            if stop():
                raise Stopped
            if apart(*pair):
                yield pair, self.compare(*pair)

    def compare(self, a: str, b: str, proof: Directions | None = None) -> MatchScore:
        left, right = self.features[a], self.features[b]
        x, y = self.entries[a], self.entries[b]

        def match(first: str, second: str) -> float | None:
            left_items, right_items = x[first], y[second]
            if not left_items or not right_items:
                return None
            independent = first == second == "K"
            if proof is None and len(left_items) == len(right_items) == 1:
                only = cosine(left_items[0][1], right_items[0][1])
                return .8 * only if independent else only
            result = compare_vectors(left_items, right_items, independent=independent, strongest=first != second)
            if proof is not None and result.matches and result.score:
                name = first if first == second else f"{first}:{second}"
                proof[name] = tuple(
                    (left.items[first][i].fragment, right.items[second][j].fragment) for i, j in result.matches
                )
            return result.score

        concepts = weighted_jaccard(left.concepts.keys(), right.concepts.keys(), self.weights)
        if proof is not None and concepts:
            term = min(left.concepts.keys() & right.concepts.keys(), key=lambda t: (-self.weights[t], t))
            proof["C"] = ((left.concepts[term], right.concepts[term]),)
        cross = [(direction, match(*direction)) for direction in (("P", "T"), ("T", "P"), ("Q", "K"), ("K", "Q"))
                 if x[direction[0]] and y[direction[1]]]
        best, score = max(cross, key=lambda item: item[1], default=((), None))
        if score and proof is not None:
            proof["cross"] = proof[":".join(best)]
        return match_score(match("T", "T"), concepts, match("M", "M"), match("Q", "Q"), match("K", "K"), score)
