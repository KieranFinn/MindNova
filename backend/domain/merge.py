"""融合：从两段对话里各挑几句，写成一段摘要，长出一个新节点。

原来两个节点都留着，融合期间只能看；消解之后又能继续聊，新节点照样在。
新节点看不到那两段对话，只看得到这段摘要，没挑中的一个字也不会带进去。
这里只有纯计算：挑哪些句子给人选、模型写的摘要合不合规矩。
"""

import re
from collections import Counter
from dataclasses import dataclass, field, replace
from datetime import datetime
from math import sqrt
from typing import Any, Sequence

from domain.analysis import KnowledgeCard
from domain.evidence import Fragment, Turn, content_revision, fragments_of
from domain.message import Message
from domain.node import TITLE_LIMIT

PER_SIDE = 6
MAX_SECTIONS = 6
MAX_TEXT = 500
MAX_POINT = 120
# 一侧最多给模型读这么多字，太长就从最近的一轮往前取
MAX_READING = 12000
SIDES = ("a", "b")
POINT_KINDS = ("question", "conclusion", "method", "limit", "open")


@dataclass(frozen=True)
class Quote:
    """指向一句原话。只记在哪，不抄内容，原话删了就真的没了。"""

    node_id: str
    message_id: str
    start: int
    end: int
    revision: str


@dataclass(frozen=True)
class Option:
    """给人勾选的一条。excerpt 是原话，knowledge 是知识卡，其余是模型提炼的。"""

    id: str
    node_id: str
    kind: str
    text: str
    quotes: tuple[Quote, ...]


@dataclass(frozen=True)
class Section:
    text: str
    # 依据哪几条选项
    cites: tuple[str, ...]


@dataclass(frozen=True)
class Merge:
    id: str
    region_id: str
    source_ids: tuple[str, ...]
    result_id: str
    question: str
    sections: tuple[Section, ...]
    # 两边说法对不上、还没有定论的
    disputes: tuple[Section, ...]
    # 选中的每一条在哪几句原话里
    quotes: dict[str, tuple[Quote, ...]] = field(default_factory=dict)
    created_at: datetime = field(default_factory=datetime.now)
    dissolved_at: datetime | None = None

    @property
    def active(self) -> bool:
        return self.dissolved_at is None


def local_options(node_id: str, side: str, turns: Sequence[Turn], cards: Sequence[KnowledgeCard]) -> list[Option]:
    """不用模型就能给的：先是已经提取过的知识卡，再是最能代表这段对话的原句。"""
    contents = {message.id: message for turn in turns for message in (turn.question, turn.answer)}
    found = [
        ("knowledge", card.content, _whole(contents[card.source_message_id]))
        for card in cards if card.source_message_id in contents
    ][:PER_SIDE]
    for piece in _typical(node_id, turns, PER_SIDE - len(found)):
        message = contents[piece.message_id]
        found.append(("excerpt", plain(message.content[piece.start:piece.end]), _quote(piece, message)))
    if not found:
        # 话都太短，挑不出句子，就给第一个问题
        question = turns[0].question
        found.append(("excerpt", plain(question.content[:MAX_POINT]), replace(_whole(question), end=min(len(question.content), MAX_POINT))))
    return [Option(f"{side}{index}", node_id, kind, text, (quote,)) for index, (kind, text, quote) in enumerate(found, start=1)]


def _typical(node_id: str, turns: Sequence[Turn], limit: int) -> list[Fragment]:
    """每轮先出一句，和这个节点里别的话共有的词越多，越有代表性。回答里没有合适的，才用提问。"""
    pieces = fragments_of(node_id, turns)
    answers = {turn.answer.id for turn in turns}
    spread = Counter(term for piece in pieces for term in piece.terms)
    worth = {id(piece): sum(spread[term] - 1 for term in piece.terms) / sqrt(len(piece.terms)) for piece in pieces}
    pool = [piece for piece in pieces if piece.message_id in answers and piece.end - piece.start <= MAX_POINT] or pieces
    ranked: list[tuple[int, float, Fragment]] = []
    for turn in turns:
        own = sorted((piece for piece in pool if piece.turn_id == turn.id), key=lambda piece: (-worth[id(piece)], piece.start))
        ranked += [(place, -worth[id(piece)], piece) for place, piece in enumerate(own)]
    ranked.sort(key=lambda item: (item[0], item[1], item[2].seq, item[2].start))
    chosen: list[Fragment] = []
    for *_, piece in ranked:
        # “第一步……”“第二步……”这样几乎一样的，留一句就够
        if len(chosen) < limit and not any(_alike(piece, other) for other in chosen):
            chosen.append(piece)
    return sorted(chosen, key=lambda piece: (piece.seq, piece.start))


def _alike(a: Fragment, b: Fragment) -> bool:
    return len(a.terms & b.terms) >= 0.6 * min(len(a.terms), len(b.terms))


def plain(text: str) -> str:
    """去掉加粗、代码、标题这些排版记号，单独拿出来看才干净。"""
    return " ".join(re.sub(r"\*\*|__|`+|^#+\s*", "", text).split())


def _quote(piece: Fragment, message: Message) -> Quote:
    return Quote(piece.node_id, piece.message_id, piece.start, piece.end, content_revision(message.content))


def _whole(message: Message) -> Quote:
    return Quote(message.node_id, message.id, 0, len(message.content), content_revision(message.content))


@dataclass(frozen=True)
class Reading:
    """给模型读的一侧：编了号的原句。放不下时只读最近的几轮。"""

    lines: dict[str, str]
    quotes: dict[str, Quote]
    turns_read: int
    turns: int


def reading_of(node_id: str, side: str, turns: Sequence[Turn], recent: int | None = None) -> Reading:
    total = len(turns)
    if recent is not None:
        turns = turns[-recent:]
    contents = {message.id: message for turn in turns for message in (turn.question, turn.answer)}
    by_turn: dict[str, list[Fragment]] = {}
    for piece in fragments_of(node_id, turns):
        by_turn.setdefault(piece.turn_id, []).append(piece)
    kept: list[Fragment] = []
    read, room = 0, MAX_READING
    for turn in reversed(turns):
        own = by_turn.get(turn.id, [])
        size = sum(piece.end - piece.start for piece in own)
        if size > room:
            break
        kept = [*own, *kept]
        room -= size
        read += 1
    lines: dict[str, str] = {}
    quotes: dict[str, Quote] = {}
    for index, piece in enumerate(kept, start=1):
        message = contents[piece.message_id]
        key = f"{side}{index}"
        lines[key] = f"{'问' if message.role == 'user' else '答'}：{message.content[piece.start:piece.end]}"
        quotes[key] = _quote(piece, message)
    return Reading(lines, quotes, read, total)


def clean_points(raw: dict[str, Any], readings: dict[str, tuple[str, Reading]]) -> list[Option]:
    """模型提炼的要点。每条都要指得出原句，指不出的不要；一边一条都不剩就算失败。"""
    options: list[Option] = []
    for side, (node_id, reading) in readings.items():
        items = raw.get(side)
        kept: list[Option] = []
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict):
                continue
            text = _text(item, MAX_POINT)
            quotes = tuple(reading.quotes[key] for key in _refs(item) if key in reading.quotes)
            if text and quotes and len(kept) < PER_SIDE:
                kind = item.get("kind")
                kept.append(Option(f"{side}{len(kept) + 1}", node_id, kind if kind in POINT_KINDS else "conclusion", text, quotes))
        if not kept:
            raise ValueError("有一边没有提炼出要点")
        options += kept
    return options


def clean_summary(raw: dict[str, Any], chosen: Sequence[Option]) -> tuple[str, tuple[Section, ...], tuple[Section, ...]]:
    """标题、摘要、分歧。没有依据的段落不要；选了却没写进去的，原样补在后面，不让人白选。"""
    title = raw.get("title")
    if not isinstance(title, str) or not title.strip() or not title.strip().isprintable():
        raise ValueError("缺少标题")
    known = {option.id for option in chosen}

    def sections(key: str) -> list[Section]:
        items = raw.get(key)
        found = [
            Section(text, cites) for item in (items if isinstance(items, list) else [])
            if (text := _text(item, MAX_TEXT)) and (cites := tuple(ref for ref in _refs(item) if ref in known))
        ]
        return found[:MAX_SECTIONS]

    body, disputes = sections("sections"), sections("disputes")
    if not body:
        raise ValueError("摘要没有依据")
    used = {ref for section in (*body, *disputes) for ref in section.cites}
    body += [Section(option.text, (option.id,)) for option in chosen if option.id not in used]
    return title.strip()[:TITLE_LIMIT].strip(), tuple(body), tuple(disputes)


def _text(item: object, limit: int) -> str:
    text = item.get("text") if isinstance(item, dict) else None
    if not isinstance(text, str) or any(not char.isprintable() and char not in "\r\n\t" for char in text):
        return ""
    return text.strip()[:limit]


def _refs(item: Any) -> list[str]:
    refs = item.get("refs")
    return list(dict.fromkeys(ref for ref in refs if isinstance(ref, str))) if isinstance(refs, list) else []
