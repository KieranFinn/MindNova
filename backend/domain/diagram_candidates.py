"""只分析节点本轮选择的原文，先在本机找出适合看图的结构，再由人决定。"""

import re
from dataclasses import dataclass

from domain.diagrams import MAX_CHARS, MAX_ITEMS, MAX_SOURCE, MAX_TEXT, TITLES, DiagramKind, validate_spec
from domain.evidence import Turn, content_revision
from domain.figure_blocks import excerpt, prose
from domain.message import OFFLINE_NOTE, Message
from domain.semantic import EvidenceRef

_NUMBERED = re.compile(r"(?:^|(?<=\s))(?:(?:第?[一二三四五六七八九十\d]{1,3})(?:步[：:]?|[.、)）](?!\d))|[-*•]\s+)\s*")
_CATEGORY = re.compile(r"(?:包括|包含|分为|可分成|由以下.*?组成|下设|由(?=.+组成))")
_COMPARE = re.compile(r"(?:对照|比较|对比|区别|相比|优点|缺点|分别是|优劣|差异|\bvs\.?\b|\|.+\|)", re.I)
_RELATION = re.compile(r"(?:影响|导致|促进|依赖|关联|相关|取决于|制约|作用于|互补|相互)")
_SEQUENCE = re.compile(r"(?:第一步|下一步|然后|接着|最后|首先|→|->)")
_SPLIT = re.compile(r"(?:\n+|[。；;！？!?]+|→|->|(?:，|,)\s*(?=然后|再|接着|最后|其次))")
_NOTES = {
    "flow": "按原文次序梳理步骤",
    "hierarchy": "把总主题与各个部分分层展示",
    "comparison": "把各项的异同放在同一张表里",
    "relation": "并列查看原文里提到的联系",
}


@dataclass(frozen=True)
class Fragment:
    ref: EvidenceRef
    text: str
    seq: int
    role: str
    truncated: bool = False


@dataclass(frozen=True)
class Candidate:
    id: str
    title: str
    type: DiagramKind
    description: str
    refs: tuple[EvidenceRef, ...]


def _read(message: Message, selection: str | None = None) -> Fragment:
    if selection is not None:
        source = selection.strip()
        if not source or source not in message.content:
            raise ValueError("选中的文字与原文不一致，请重新选择或改用完整回答")
    else:
        source = message.content.strip()
    truncated = len(source) > MAX_SOURCE
    start = message.content.index(source)
    source = source[:MAX_SOURCE].rstrip()
    ref = EvidenceRef(message.node_id, message.id, start, start + len(source), content_revision(message.content))
    shown = excerpt(message, ref.start, ref.end)
    if selection and not shown:
        raise ValueError("请选择图示之外的回答正文")
    return Fragment(ref, shown, message.seq, message.role, truncated)


def _structured(text: str) -> bool:
    sample = text[:MAX_SOURCE]
    return bool((len(_NUMBERED.findall(sample)) > 1 or _CATEGORY.search(sample)
                 or _COMPARE.search(sample) or _RELATION.search(sample) or _SEQUENCE.search(sample))
                and len(_segments(sample)) > 1)


def sources(
    turns: list[Turn], ids: list[str] | None = None, selection: tuple[str, str] | None = None,
) -> list[Fragment]:
    if selection and ids is not None:
        raise ValueError("一次只能选择具体文字或完整消息")
    if selection:
        ids = [selection[0]]
    if ids is not None:
        available = {m.id: m for turn in turns for m in (turn.question, turn.answer)}
        if not ids or len(set(ids)) != len(ids) or any(key not in available for key in ids):
            raise ValueError("请选择本节点已经完成的问答，每条只选一次")
        return [_read(available[key], selection[1] if selection else None) for key in ids]
    # 优先使用完整回答。回答很简略、原问题里才有结构时，或者只有离线占位回答时，读提问。
    result = []
    for turn in turns:
        ask, reply = turn.question, turn.answer
        use_question = reply.content.endswith(OFFLINE_NOTE) or (_structured(ask.content) and not _structured(prose(reply.content)))
        result.append(_read(ask if use_question else reply))
    return result


def _label(text: str, maximum: int = MAX_TEXT) -> str:
    value = " ".join(text.lstrip(" *#|>\n\t：:，,。.").rstrip(" *|\n\t：:，,。.").split())
    return value if len(value) <= maximum else value[:maximum - 1] + "…"


def _table(text: str) -> list[list[str]]:
    rows = []
    for line in text.splitlines():
        if "|" not in line:
            continue
        fields = [part.strip() for part in line.strip().strip("|").split("|")]
        if all(re.fullmatch(r":?-{2,}:?", cell) for cell in fields):
            continue
        if any(not cell for cell in fields):
            return []
        rows.append(fields)
    return rows if len(rows) > 2 and 2 <= len(rows[0]) <= 5 and all(len(row) == len(rows[0]) for row in rows) else []


def _segments(text: str) -> list[str]:
    matches = list(_NUMBERED.finditer(text))
    if len(matches) > 1:
        pieces = _NUMBERED.split(text)[1:]
    elif cat := _CATEGORY.search(text):
        pieces = re.split(r"(?:[、，,；;。]|以及|和|与|\n)+", text[cat.end():].removesuffix("组成"))
    else:
        pieces = _SPLIT.split(text)
    if len([part for part in pieces if part.strip()]) < 2:
        pieces = re.split(r"(?:[，,、]|与|和|相比|导致|促进|依赖|影响|而)", text)
    return list(dict.fromkeys(cleaned for part in pieces if (cleaned := _label(part))))


def find_candidates(
    title: str, fragments: list[Fragment], explicit: bool, with_relations: set[str],
) -> list[Candidate]:
    """一次最多给三项。先选有明显结构的原话；手动圈选以用户选择的范围为准。"""
    if not fragments:
        return []
    if explicit and sum(len(item.text) for item in fragments) > MAX_CHARS:
        raise ValueError("选中的消息太长，请减少条数或只选择一段原文")
    result: list[Candidate] = []

    def offer(chosen: list[Fragment], fallback: bool) -> None:
        text = "\n".join(item.text for item in chosen)
        if len(_segments(text)) < 2:
            return
        kinds: list[DiagramKind] = []
        if _COMPARE.search(text):
            kinds.append("comparison")
        if len(_NUMBERED.findall(text)) > 1 or _SEQUENCE.search(text):
            kinds.append("flow")
        if _CATEGORY.search(text):
            kinds.append("hierarchy")
        if _RELATION.search(text) or any(item.ref.message_id in with_relations for item in chosen):
            kinds.append("relation")
        if not kinds and fallback:
            kinds.append("comparison" if len(chosen) > 1 else "flow")
        for kind in kinds:
            refs = tuple(item.ref for item in chosen)
            if any(entry.refs == refs and entry.type == kind for entry in result):
                continue
            name = f"{_label(title, 24)} · {TITLES[kind]}"
            result.append(Candidate(f"c{len(result) + 1}", name, kind, _NOTES[kind], refs))
            if len(result) >= 3:
                return

    if explicit:
        offer(fragments, True)
    else:
        for item in reversed(fragments):
            offer([item], False)
            if len(result) == 3:
                break
        if not result and len(fragments) >= 2:
            offer(fragments[-2:], True)
    return result


def local_spec(title: str, kind: DiagramKind, material: dict[str, str]) -> dict:
    """不推断原文没说过的机制。按原文的顺序、列和主题生成可读的提纲。"""
    data = {"version": 1, "type": kind, "title": f"{_label(title, 24)} · {TITLES[kind]}", "items": [], "edges": []}
    rows, edges = data["items"], data["edges"]

    def add(label: str, refs: list[str], cells: list[str] | None = None) -> None:
        item = {"id": f"p{len(rows) + 1}", "label": label, "refs": refs}
        if cells is not None:
            item["cells"] = cells
        rows.append(item)

    first = next(iter(material.values()))
    if kind == "comparison" and len(material) == 1 and (table := _table(first)):
        header, *values = table
        data["columns"] = [_label(cell, 24) for cell in header]
        for row in values:
            add(_label(row[0]), list(material), [_label(cell, 96) for cell in row[1:]])
        return validate_spec(data, kind, set(material))

    if kind == "hierarchy":
        subject = _CATEGORY.split(first, maxsplit=1)[0] if _CATEGORY.search(first) else title
        add(_label(subject) or _label(title), list(material))
    if kind == "comparison":
        data["columns"] = ["条目", "原文要点"]
    for ref, text in material.items():
        parts = _segments(text)
        if len(material) > 1 and len(parts) > MAX_ITEMS // len(material):
            raise ValueError("要点太多，请减少选中的消息或拆成几张图")
        for part in parts:
            if kind == "comparison":
                pair = re.split(r"[：:]", part, maxsplit=1)
                if len(pair) == 2 and all(value.strip() for value in pair):
                    add(pair[0], [ref], [pair[1]])
                else:
                    add(f"第 {len(rows) + 1} 项", [ref], [part])
            else:
                add(part, [ref])
    for index, row in enumerate(rows[1:], start=1):
        if kind == "comparison":
            break
        previous = rows[0] if kind == "hierarchy" else rows[index - 1]
        label = "同段" if kind == "relation" and row["refs"] == previous["refs"] else "并读" if kind == "relation" else ""
        edges.append({"from": previous["id"], "to": row["id"], "label": label})
    return validate_spec(data, kind, set(material))
