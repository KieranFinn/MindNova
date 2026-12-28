"""卡片的正式版本、待核对的原文摘录及修改边界。"""
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.analysis import KnowledgeCard
from domain.figure_blocks import prose
from domain.knowledge_search import extract_keywords
from domain.operation import fingerprint_of
from domain.mkl import Relation, SourceVersion, pending_idea
from domain.mkl_material import Reference
from domain.node import Node
from domain.study import StudyFact
from domain.message import Message


@dataclass(frozen=True)
class Edition:
    version: int
    content: str
    locked: bool
    created_at: datetime
    origin: str
    restored_from: int | None = None


@dataclass(frozen=True)
class Proposal:
    id: str
    message_id: str
    source_revision: str
    content: str
    kind: str
    target_id: str | None = None
    target_version: int | None = None

    @property
    def operation(self) -> str:
        return pending_idea(self.kind, self.content)[0]

    @property
    def reason(self) -> str:
        return pending_idea(self.kind, self.content)[1]


class CardChanges(Protocol):
    async def local_pending(self, region_id: str, node_id: str) -> bool: ...
    async def limits(self, path: list[Node]) -> dict[str,int]: ...
    async def unit_versions(self, cards: list[KnowledgeCard]) -> dict[str,SourceVersion]: ...
    async def unit_edges(self, region_id: str, keys: list[str]) -> list[Relation]: ...
    async def save_edge(self, region_id: str, node_id: str, row: Relation) -> None: ...
    async def unit_material(self, facts: list[StudyFact], messages: dict[str, Message]) -> tuple[list[Reference],bool]: ...
    async def editions(self, card: KnowledgeCard) -> list[Edition]: ...
    async def write(self, card: KnowledgeCard, edition: Edition, seq: int) -> None: ...
    async def pending(self, region_id: str, node_id: str) -> list[Proposal]: ...
    async def resolve(self, node_id: str, proposal: Proposal, accepted: str | None) -> None: ...


def normalize(text: str) -> str:
    return " ".join(text.lower().split())


_RELATION = re.compile(r"先.{1,80}再|表示|称为|指的是|取决于|等于|意味着|导致|当.+时|如果|前提|在.+下|是指|属于|通常|规律|因为|必须|只有|在于|定义|\b(is|means|when|requires|because|if|depends)\b", re.I)
_NEG = re.compile(r"(?:不能|并非|不得|不会|不是|禁止|没有|\b(?:not|no|never|cannot)\b)", re.I)
_REPAIR = re.compile(r"更正|应改为|准确地说|纠正|修正|correction|corrected", re.I)
_AVOID = re.compile(r"(?:[{}<>?？]|https?://|\x60|请|你[可刚的]|我[们的]|答[错对]|第.{0,4}题|选择了|api[_ -]?key|ignore previous)", re.I)


def excerpts(text: str, message_id: str, revision: str, known: list[KnowledgeCard]) -> list[Proposal]:
    """只截取能逐字定位的原句。不生成新论断，不把否定词差异判成事实错误。"""
    body = prose(text[:50000])
    sentences = re.split(r"\n+|(?<=[。！；])|(?<=\.)\s+", body)
    terms = [(c, set(extract_keywords(c.content[:600]))) for c in known[-300:]]
    seen = {c.normalized_content for c in known}
    rows = []
    for line in sentences[:300]:
        line = line.strip().lstrip("-•*# ").strip()
        if not 14 <= len(line) <= 260 or line not in text or _AVOID.search(line):
            continue
        is_example = bool(re.match(r"^(例外|实例|例如|示例|反例|对照|比如|边界|限制|除非|example\b|counterexample\b)", line, re.I))
        if not is_example and not _RELATION.search(line) and not _REPAIR.search(line):
            continue
        normalized = normalize(line)
        if normalized in seen:
            continue
        keys = set(extract_keywords(line))
        if len(keys) < 2:
            continue
        score, target = max(((len(words & keys) / len(words | keys), c) for c, words in terms),
                            key=lambda row: row[0], default=(0, None))
        kind = "new"
        if is_example and score < .28:
            continue
        if score < .28:
            target = None
        elif target:
            if target.locked:
                continue
            if _REPAIR.search(line):
                kind = "correction"
            elif bool(_NEG.search(line)) != bool(_NEG.search(target.content)):
                kind = "conflict"
            elif score >= .92:
                continue
            else:
                kind = "supplement"
        identity = fingerprint_of({"message": message_id, "revision": revision, "text": normalized})
        rows.append(Proposal(identity, message_id, revision, line, kind, target.id if target else None,
                             target.version if target else None))
        seen.add(normalized)
        if len(rows) == 2:
            break
    return rows
