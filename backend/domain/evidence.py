"""把节点自己的完整问答切成一句句原文，每一句都能点回去。纯函数，不读库、不调模型。

位置一律用原文里的字符序号 [start, end)，不受大小写、全角半角、表情符号影响。
"""

import hashlib
import re
from dataclasses import dataclass
from typing import Iterable, Sequence
from unicodedata import normalize

from domain.knowledge_search import extract_keywords
from domain.figure_blocks import prose
from domain.message import OFFLINE_NOTE, Message
from domain.node import Node

# 分句或词表一改，以前算的分数就不能和现在的比
TERMS_VERSION = "terms-v1"
MAX_FRAGMENT = 400
# 一句里连两个像样的词都没有，说明不了任何问题
MIN_TERMS = 2
_SENTENCE = re.compile(r"[^\n]*?(?:[。！？!?；;…]+[”’」』）)]*|\.(?=\s)|(?=\n)|\Z)", re.ASCII)
# 列表符号、标题井号、引用箭头不算内容
_LEAD = re.compile(r"(?:\s|[-*+>#]+\s|\d+[.、)]\s)*")
_NUMBER = re.compile(r"[0-9一二三四五六七八九十百千万两几半]+")
# 问法、客套和虚指的时间数量，谁都会说
_FRAMES = frozenset((
    "要不要 不要 要不 多少 是多少 多久 多远 多大 怎么办 么办 么时 时候 什么时候 有没有 有没 没有 能不能 不能 会不会 不会"
    " 一个 一次 一天 一点 一下 一些 有些 有点 几个 几天 这样 那样 一样 其实 就是 不是 还是 只是 如果 因为 所以 但是 然后 比如 或者"
    " 左右 大约 大概 以上 以下 以后 以前 之后 之前 的话 谢谢 谢谢你 继续 继续说"
).split())
# 含这些字的相邻两字多半跨在两个词中间，不说明任何内容
_FUNCTION = frozenset("的了是在和就也都很把被给让与及而又或以这那其它们我你他她吗呢吧啊着")


@dataclass(frozen=True)
class Turn:
    """一问一答，编号取提问的编号。"""

    id: str
    question: Message
    answer: Message


@dataclass(frozen=True)
class Fragment:
    node_id: str
    message_id: str
    turn_id: str
    seq: int
    start: int
    end: int
    terms: frozenset[str]


@dataclass(frozen=True)
class Evidence:
    """拿给人看的一句原话。start、end 是要紧的那一段在消息里的位置，quote 是显示出来的整句。"""

    node_id: str
    message_id: str
    seq: int
    role: str
    start: int
    end: int
    revision: str
    quote: str


def completed_turns(messages: Sequence[Message]) -> tuple[list[Turn], int]:
    """配好对的完整问答，以及没有得到完整回答的提问数。旧数据没有请求编号，只认紧挨着的一问一答。"""
    ordered = sorted((item for item in messages if item.role != "system"), key=lambda item: item.seq)
    answers = {
        item.request_id: item for item in ordered
        if item.role == "assistant" and item.request_id and _complete(item)
    }
    turns: list[Turn] = []
    questions = 0
    for message, following in zip(ordered, [*ordered[1:], None]):
        if message.role != "user":
            continue
        questions += 1
        if message.request_id:
            answer = answers.get(message.request_id)
        else:
            adjacent = following and following.role == "assistant" and not following.request_id and _complete(following)
            answer = following if adjacent else None
        if answer and _complete(message):
            turns.append(Turn(message.id, message, answer))
    return turns, questions - len(turns)


def fragments_of(node_id: str, turns: Iterable[Turn]) -> list[Fragment]:
    """节点里的每一句。同一句说过两遍只留最早那次，复制十遍也不会变成十条依据。"""
    result: list[Fragment] = []
    seen: set[str] = set()
    for turn in turns:
        for message in (turn.question, turn.answer):
            if message.content.endswith(OFFLINE_NOTE):
                continue
            text = prose(message.content, preserve_offsets=True) if message.role == "assistant" else message.content
            for start, end in _spans(text):
                text, _ = flatten(message.content[start:end])
                key = " ".join(text.split())
                terms = frozenset(term for term in extract_keywords(text) if _meaningful(term))
                if len(terms) >= MIN_TERMS and key not in seen:
                    seen.add(key)
                    result.append(Fragment(node_id, message.id, turn.id, message.seq, start, end, terms))
    return result


def flatten(text: str) -> tuple[str, list[int]]:
    """统一全角半角和大小写。第二项是每个字在原文里的序号，用来把匹配到的词指回原文。"""
    characters: list[str] = []
    origin: list[int] = []
    for index, character in enumerate(text):
        for item in normalize("NFKC", character).casefold():
            characters.append(item)
            origin.append(index)
    return "".join(characters), origin


def content_revision(content: str) -> str:
    return hashlib.sha256(content.encode()).hexdigest()[:16]


def surrounding(content: str, start: int, end: int) -> str:
    """把存下的位置还原成当时看到的原句，不复制一份正文。"""
    for left, right in _spans(content):
        if left <= start and end <= right:
            return content[left:right]
        if left > start:
            break
    return content[start:end]


def revision_of(nodes: Iterable[Node], messages: Iterable[Message], salt: str = "") -> str:
    """标题、是否确认、每句话的内容都没变，编号就不变。拖动位置、切换选中不影响。"""
    digest = hashlib.sha256(salt.encode())
    for node in sorted(nodes, key=lambda item: item.id):
        digest.update(f"\n{node.id}|{node.title}|{node.virtual}".encode())
    for message in sorted(messages, key=lambda item: (item.node_id, item.seq, item.id)):
        digest.update(f"\n{message.id}|{message.status}|{content_revision(message.content)}".encode())
    return digest.hexdigest()[:16]


def _complete(message: Message) -> bool:
    return message.status == "completed" and bool(message.content.strip())


def _meaningful(term: str) -> bool:
    return term not in _FRAMES and not _NUMBER.fullmatch(term) and (len(term) != 2 or not _FUNCTION.intersection(term))


def _spans(text: str) -> Iterable[tuple[int, int]]:
    """先按换行和句末分，一句超过上限再硬切。"""
    for match in _SENTENCE.finditer(text):
        start, end = match.span()
        start = min(end, _LEAD.match(text, start, end).end())  # type: ignore[union-attr]
        while end > start and text[end - 1].isspace():
            end -= 1
        for at in range(start, end, MAX_FRAGMENT):
            yield at, min(at + MAX_FRAGMENT, end)
