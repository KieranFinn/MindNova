"""向上概括只参考每个起点自己的完整问答。模型建议要校验后才能变成节点。"""

from dataclasses import dataclass
from unicodedata import normalize

from domain.message import Message
from domain.node import Node, checked_title


QUESTION_LIMIT = 100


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
            turns.append((question.content, message.content))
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
