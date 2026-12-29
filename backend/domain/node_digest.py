"""逐字段核对轻量模型的建议。只把能从当时材料查到的表述带到下一轮。"""
from dataclasses import dataclass
import re

from domain.context_policy import correcting, rephrasing, terms


LIMIT_NOTE = re.compile(r"(?:总计|不超过|最多)?\s*\d+\s*字(?:以内|内|限制)")


def supported(text: str, material: str) -> bool:
    """拒绝模型新增的数值。这项核对不代替语义审核。"""
    if LIMIT_NOTE.search(text) and text not in material:
        return False
    compact = "".join(material.split())
    # 小模型会在概述中自行变形公式。保留原表达，无法核对的推导不作为下轮前提。
    formula = r"[a-zA-Z0-9_]+(?:[=+\-*/×÷^][(]*[a-zA-Z0-9_]+)+"
    if any(term not in compact for term in re.findall(formula, "".join(text.split()))):
        return False
    numbers = r"(?<![\w.])[+-]?\d+(?:\.\d+)?"
    return set(re.findall(numbers, text, flags=re.ASCII)) <= set(re.findall(numbers, material, flags=re.ASCII))


def clean(value: object, limit: int, *, optional=False) -> str:
    if optional and (value is None or value == ""):
        return ""
    if not isinstance(value, str) or len(value) > limit or not value.strip():
        raise ValueError("节点摘要长度不符")
    if any(ord(c) < 32 and c not in "\n\t\r" or 0xD800 <= ord(c) <= 0xDFFF for c in value):
        raise ValueError("节点摘要含无效字符")
    return value.strip()


@dataclass(frozen=True)
class Topic:
    id: str
    text: str
    merges: int = 0


def validated(proposal: object, size: int, source: str) -> str:
    try:
        value = clean(proposal, size, optional=True)
    except ValueError:
        return ""
    return value if value and supported(value, source) else ""


_STOP = re.compile(r"(?<=[。！？；!?])|(?<=[.])(?=\s)|[\n\r]+")
_DIVIDER = re.compile(r"^\|?[\s:|-]+\|?$")


def segments(source: str) -> list[str]:
    # 保留条件和结论所在的完整一句或一行，不能把比较表拆成独立数字。
    rows = (part.strip() for part in _STOP.split(source))
    return list(dict.fromkeys(part for part in rows if part and not _DIVIDER.fullmatch(part)))


def _extract(source: str, size: int, guide: str = "") -> str:
    """模型决定重点，原句提供事实。先保留目标、比较表头和结论，再按原顺序补入依据。"""
    parts = segments(source)
    if not parts:
        return source[:size].strip()
    if guide and len(source) <= size and not any("|" in p for p in parts):
        if any(part.rstrip("。.!！") == guide.rstrip("。.!！") for part in parts):
            return guide
    if len(source) <= size:
        return source
    wanted = terms(guide)
    priority = [0, len(parts) - 1]
    table = [i for i, part in enumerate(parts) if part.count("|") >= 2]
    if table:
        # 去掉装饰性的外框，保留每行条件、比较维度和结论。放不下整表也要看到两端。
        for i in table:
            if parts[i].startswith("|") and parts[i].endswith("|"):
                parts[i] = parts[i][1:-1]
        priority += [table[0], table[-1], *table[1:-1]]
    rest = range(1, len(parts) - 1)
    priority += sorted(rest, key=lambda i: len(wanted & terms(parts[i])), reverse=True) if wanted else rest
    chosen = {}
    left = size
    for i in dict.fromkeys(priority):
        part = parts[i]
        if len(part) + bool(chosen) <= left:
            left -= len(part) + bool(chosen)
            chosen[i] = part
    if chosen:
        return "\n".join(chosen[i] for i in sorted(chosen))
    # 没有句界的长段落用显式省略号，避免被当作完整结论。
    head = size * 2 // 3
    return source[:head].rstrip() + "…" + source[-(size - head - 1):].lstrip()


def digest(source: str, proposal: object = None, *, limit: int = 200) -> str:
    if len(source) <= limit:
        return source
    value = validated(proposal, limit, source)
    # 保留原句边界，防止模型在否定或条件后截出半句。
    return _extract(source, limit, value)


_GENERIC = re.compile(r"我(?:想|还)?(?:知道|问|了解|理解)|为什么|怎么|刚才|之前|回到|还是|能不能|一下|说法|讲讲|例子|举例|解释|问题|什么|怎样|这个|那个|关于|请问|再讲|一遍")
_RETURN = re.compile(r"回到|再谈|刚才|之前|先前|上一个|前面|最初|back to|revisit", re.I)


def _keys(text: str):
    return terms(_GENERIC.sub(" ", text))


def update_topics(prior: tuple[Topic, ...], key: str, question: str, reply: dict) -> tuple[Topic, ...]:
    """只允许修改提问确实指到的目标，判断不可靠时不覆盖旧问题。"""
    topics = list(prior)
    proposed = reply.get("match")
    if type(proposed) is not int or not 0 <= proposed <= len(topics):
        return prior
    topic = validated(reply.get("topic"), 50, "\n".join([question, *(t.text for t in topics)]))
    if not topic:
        return prior
    keys = _keys(question)
    scores = [len(keys & _keys(t.text)) for t in topics]
    best = max(scores, default=0)
    exact = next((i for i, t in enumerate(topics, 1) if question.strip() == t.text), 0)
    repeat = rephrasing(question)
    if exact:
        proposed = exact
    elif topics and (_RETURN.search(question) or repeat):
        if best and scores.count(best) == 1:
            proposed = scores.index(best) + 1
        elif repeat and not _RETURN.search(question):
            proposed = len(topics)
    elif proposed:
        # 模型可能照抄上一轮的意图。当前问题已换条件且没有对应依据时，保留独立问题。
        overlap = scores[proposed-1]
        cue = reply.get("cue")
        focus = _keys(cue) if isinstance(cue, str) and cue in question else set()
        shifted = (len(keys) >= 3 and overlap == 0 or
                   len(focus) >= 3 and not focus & _keys(topics[proposed-1].text) and overlap*4 < len(keys))
        subject = re.match(r"^(?:那么?|如果|改问|换成|至于)?[，, ]?([^。！？，,?]{2,12})呢[？?]?", question)
        different = subject and not _keys(subject[1]) & _keys(topics[proposed-1].text)
        if (best > overlap or reply.get("relation") == "举例" or (different or shifted) and not correcting(question)):
            proposed = 0
    if proposed:
        old = topics.pop(proposed-1)
        # 纯举例与换说法不应把有意义的题目改成“能否再举例”。
        if (repeat or _RETURN.search(question) or not _keys(topic) & _keys(old.text)
                or any(t.text == topic for t in topics)):
            topic = old.text
        topics.append(Topic(old.id, topic, old.merges + 1))
    else:
        if (keys and not keys & _keys(topic)) or any(t.text == topic for t in topics):
            topic = _extract(question.strip(), 50)
        if not topic or any(t.text == topic for t in topics):
            return prior
        topics.append(Topic(key, topic))
    return tuple(topics[-5:])
