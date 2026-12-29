import re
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
