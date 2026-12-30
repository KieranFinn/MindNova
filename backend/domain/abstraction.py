"""向上概括只参考每个起点自己的完整问答。模型建议要校验后才能变成节点。"""

from collections import Counter
from dataclasses import dataclass
from unicodedata import normalize

from domain.evidence import content_revision
from domain.figure_blocks import prose
from domain.message import Message
from domain.node import Node, checked_title
from domain.operation import fingerprint_of


QUESTION_LIMIT = 100


@dataclass(frozen=True)
class ExpectedRoot:
    """用户发起预览时看到的起点。旧客户端可能没有轮次。"""

    id: str
    title: str
    rounds: int | None = None


def same_roots(expected: list[ExpectedRoot], roots: list[Node], messages: list[Message]) -> bool:
    seen = {item.id: item for item in expected}
    if len(seen) != len(expected) or set(seen) != {node.id for node in roots}:
        return False
    rounds = Counter(m.node_id for m in messages if m.role == "assistant" and m.status == "completed")
    return all(
        seen[node.id].title == node.title and seen[node.id].rounds in (None, rounds[node.id])
        for node in roots
    )


def abstraction_revision(nodes: list[Node], root_messages: list[Message]) -> str:
    """所有起点都必须没有子节点。校验树和起点问答，拖动坐标和切换视图不改变输入。"""
    return fingerprint_of({
        "tree": [
            (n.id, n.created_at.isoformat(), n.title, n.parent_id, n.depth, n.virtual, n.merge_id, n.adoption_version,
             [(link.source_id, link.kind, link.through) for link in n.sources])
            for n in nodes
        ],
        "messages": [
            (m.node_id, m.id, m.seq, m.role, m.status, m.request_id, content_revision(m.content))
            for m in root_messages
        ],
    })


@dataclass(frozen=True)
class Suggestion:
    """一个待探索的方向，和用来开头的问题。"""

    title: str
    question: str


@dataclass(frozen=True)
class Abstraction:
    parent: str | None
    reason: str
    siblings: list[Suggestion]


def root_examples(roots: list[Node], messages: list[Message]) -> dict[str, list[tuple[str, str]]]:
    """每个起点取最初和最近的一轮。未完成的回答不能连同提问一起泄露给概括模型。"""
    examples: dict[str, list[tuple[str, str]]] = {node.id: [] for node in roots}
    questions: dict[str, Message] = {}
    for message in messages:
        if message.node_id not in examples:
            continue
        question = questions.pop(message.node_id, None)
        if message.status != "completed":
            continue
        if message.role == "user":
            questions[message.node_id] = message
        elif message.role == "assistant" and question and question.request_id == message.request_id:
            turns = examples[message.node_id]
            if len(turns) == 2:
                turns.pop()
            turns.append((question.content, prose(message.content)))
    return examples


def title_key(title: str) -> str:
    return " ".join(normalize("NFKC", title).casefold().split())


def _title(value: object) -> str:
    if not isinstance(value, str) or not value.strip().isprintable():
        raise ValueError("无效的主题标题")
    return checked_title(value)


def _question(value: object) -> str | None:
    """没写好就当没有，不拿固定的句子顶上。"""
    text = " ".join(value.split()) if isinstance(value, str) else ""
    return text if text.isprintable() and 0 < len(text) <= QUESTION_LIMIT else None


def clean_abstraction(raw: dict[str, object], roots: list[Node]) -> Abstraction:
    reason = raw.get("reason")
    siblings = raw.get("siblings")
    if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 200:
        raise ValueError("缺少概括理由或理由太长")
    if "parent" not in raw or not isinstance(siblings, list):
        raise ValueError("概括的字段不完整")
    if raw["parent"] is None:
        if siblings:
            raise ValueError("没有上层主题时不能添加平行主题")
        return Abstraction(None, reason.strip(), [])

    parent = _title(raw["parent"])
    seen = {title_key(node.title) for node in roots}
    if title_key(parent) in seen:
        raise ValueError("上层主题不能重复已有起点")
    seen.add(title_key(parent))
    suggestions: list[Suggestion] = []
    for item in siblings:
        fields = item if isinstance(item, dict) else {"title": item}
        title, question = _title(fields.get("title")), _question(fields.get("question"))
        key = title_key(title)
        if question and key not in seen:
            suggestions.append(Suggestion(title, question))
            seen.add(key)
    return Abstraction(parent, reason.strip(), suggestions[:2] if len(roots) == 1 else [])
