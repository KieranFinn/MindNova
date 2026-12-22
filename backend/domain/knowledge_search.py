import re
from dataclasses import dataclass
from typing import Iterable

from domain.analysis import KnowledgeCard


_WORD = re.compile(r"[a-z0-9]+(?:[_-][a-z0-9]+)*")
_CJK = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]+")
_WORD_BOUNDARY = re.compile(r"[a-z0-9]")
_STOP_WORDS = {
    "a", "an", "and", "are", "can", "could", "do", "does", "for", "how", "i", "in",
    "is", "it", "me", "of", "on", "or", "please", "the", "to", "what", "when", "where",
    "which", "why", "with", "you", "你的", "我们", "如何", "怎么", "怎样", "什么", "为什么",
    "为何", "哪些", "是否", "可以", "能否", "请问", "一下", "当前", "问题", "当前问题", "相关",
    "知识", "知识点", "介绍", "解释", "前问", "题的",
}


@dataclass(frozen=True)
class KnowledgeMatch:
    card: KnowledgeCard
    score: float
    matched_keywords: tuple[str, ...]


def _normalized(text: str) -> str:
    return " ".join(text.casefold().split())


def extract_keywords(text: str) -> tuple[str, ...]:
    normalized = _normalized(text)
    keywords: list[str] = []
    seen: set[str] = set()

    def add(term: str) -> None:
        if term and term not in _STOP_WORDS and term not in seen:
            seen.add(term)
            keywords.append(term)

    for match in _WORD.finditer(normalized):
        term = match.group()
        if len(term) > 1:
            add(term)
    for match in _CJK.finditer(normalized):
        phrase = match.group()
        if len(phrase) == 1:
            add(phrase)
            continue
        if len(phrase) <= 8:
            add(phrase)
        for index in range(len(phrase) - 1):
            add(phrase[index:index + 2])
    return tuple(keywords)


def _term_score(term: str, content: str) -> float:
    if _WORD_BOUNDARY.fullmatch(term[0]):
        exact = re.search(rf"(?<![a-z0-9]){re.escape(term)}(?![a-z0-9])", content)
        if exact:
            return 3.0
        return 1.0 if term in content else 0.0
    if term not in content:
        return 0.0
    if len(term) >= 3:
        return 3.0
    if len(term) == 2:
        return 1.0
    return 0.25


def rank_knowledge(
    cards: Iterable[KnowledgeCard],
    question: str,
    limit: int = 20,
) -> list[KnowledgeMatch]:
    if limit < 1:
        raise ValueError("Search limit must be positive")
    keywords = extract_keywords(question)
    if not keywords:
        return []
    compact_question = re.sub(r"[^\w\u3400-\u4dbf\u4e00-\u9fff]+", "", _normalized(question))
    matches: list[KnowledgeMatch] = []
    for card in cards:
        content = _normalized(card.content)
        compact_content = re.sub(r"[^\w\u3400-\u4dbf\u4e00-\u9fff]+", "", content)
        matched: list[str] = []
        raw_score = 0.0
        for term in keywords:
            score = _term_score(term, content)
            if score:
                matched.append(term)
                raw_score += score
        if len(compact_question) >= 2 and compact_question in compact_content:
            raw_score += 6.0
        if matched:
            matches.append(
                KnowledgeMatch(
                    card=card,
                    score=round(raw_score / len(keywords), 6),
                    matched_keywords=tuple(matched),
                )
            )
    matches.sort(key=lambda match: (-match.score, match.card.created_at, match.card.id))
    return matches[:limit]
