"""一对节点之间可以有几种判断。它们不改变节点的来历，也不给对话增加读取权限。"""

import hashlib
import json
from collections import defaultdict, deque
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Iterable, Literal

from domain.evidence import Evidence, completed_turns, content_revision, surrounding
from domain.message import Message

RelationKind = Literal[
    "similar", "hierarchy", "component", "causal", "application",
    "complement", "prerequisite", "contradiction", "analogy",
]
RelationStatus = Literal["active", "review"]
SYMMETRIC = frozenset({"similar", "complement", "contradiction", "analogy"})
ACYCLIC = {"hierarchy": "包含", "component": "组成", "prerequisite": "前置"}


@dataclass(frozen=True)
class EvidenceRef:
    """只记原文在什么位置。序号、角色和文字都要从还在的消息里读。"""

    node_id: str
    message_id: str
    start: int
    end: int
    revision: str
    exact: bool = False

    @classmethod
    def of(cls, proof: Evidence) -> "EvidenceRef":
        # 手动选择的片段和模型实际采用的引文，有时只是整句中的一小段。
        return cls(proof.node_id, proof.message_id, proof.start, proof.end, proof.revision,
                   len(proof.quote) == proof.end - proof.start)


@dataclass(frozen=True)
class Interpretation:
    from_id: str
    to_id: str
    kind: RelationKind
    reason: str
    from_condition: str = ""
    to_condition: str = ""
    mechanism: str = ""

    def normalize(self) -> "Interpretation":
        if self.from_id == self.to_id:
            raise ValueError("请选两个不同的节点")
        if not self.reason.strip():
            raise ValueError("请写下你判断这条联系成立的理由")
        cause = self.kind == "causal"
        contrary = self.kind == "contradiction"
        source = self.from_condition.strip() if contrary or cause else ""
        target = self.to_condition.strip() if contrary else ""
        mechanism = self.mechanism.strip() if self.kind == "analogy" or cause else ""
        if contrary and not (source and target):
            raise ValueError("判断矛盾前，请分别写明双方结论的适用条件")
        if cause and not (source and mechanism):
            raise ValueError("同时出现不足以证明因果，请写明条件和作用机制")
        if self.kind == "analogy" and not mechanism:
            raise ValueError("请写明两边对应的机制")
        a, b = self.from_id, self.to_id
        if self.kind in SYMMETRIC and a > b:
            a, b, source, target = b, a, target, source
        return Interpretation(a, b, self.kind, self.reason.strip(), source, target, mechanism)


@dataclass(frozen=True)
class SemanticRelation:
    id: str
    region_id: str
    from_id: str
    to_id: str
    kind: RelationKind
    reason: str
    method: str
    status: RelationStatus
    version: int
    created_at: datetime
    from_condition: str = ""
    to_condition: str = ""
    mechanism: str = ""
    refs: tuple[EvidenceRef, ...] = ()

    def outline(self) -> dict[str, object]:
        return outline(self.id, self.from_id, self.to_id, self.kind, self.status, self.version)

    def review(self) -> "SemanticRelation":
        return replace(self, status="review", version=self.version + 1) if self.status == "active" else self


def outline(key: str, source: str, target: str, kind: str, status: str, version: int) -> dict[str, object]:
    return {"id": key, "fromId": source, "toId": target, "kind": kind, "status": status, "version": version}


@dataclass(frozen=True)
class Dismissal:
    id: str
    region_id: str
    from_id: str
    to_id: str
    evidence_revision: str
    created_at: datetime
    refs: tuple[EvidenceRef, ...]


def signature(refs: Iterable[EvidenceRef]) -> str:
    """换一端作焦点、换排序、加一轮无关的问答，都不改变证据。"""
    positions = sorted((ref.node_id, ref.message_id, ref.start, ref.end, ref.revision) for ref in refs)
    return hashlib.sha256(json.dumps(positions).encode()).hexdigest()


class Originals:
    """只从本节点已完成且配成对的问答里核对证据。每条消息只算一次版本。"""

    def __init__(self, formal: set[str], messages: Iterable[Message]):
        own: defaultdict[str, list[Message]] = defaultdict(list)
        for message in messages:
            if message.node_id in formal:
                own[message.node_id].append(message)
        self.messages: dict[str, Message] = {}
        self.revisions: dict[str, str] = {}
        for items in own.values():
            turns, _ = completed_turns(items)
            for turn in turns:
                for message in (turn.question, turn.answer):
                    self.messages[message.id] = message

    def covers(self, source: str, target: str, refs: tuple[EvidenceRef, ...]) -> bool:
        return (source != target and {ref.node_id for ref in refs} == {source, target}
                and all(self._valid(ref) for ref in refs))

    def _valid(self, ref: EvidenceRef) -> bool:
        message = self.messages.get(ref.message_id)
        if not message or message.node_id != ref.node_id or not 0 <= ref.start < ref.end <= len(message.content):
            return False
        if message.id not in self.revisions:
            self.revisions[message.id] = content_revision(message.content)
        return self.revisions[message.id] == ref.revision and bool(message.content[ref.start:ref.end].strip())

    def quote(self, ref: EvidenceRef) -> Evidence | None:
        if not self._valid(ref):
            return None
        message = self.messages[ref.message_id]
        text = message.content[ref.start:ref.end] if ref.exact else surrounding(message.content, ref.start, ref.end)
        return Evidence(ref.node_id, message.id, message.seq, message.role, ref.start, ref.end, ref.revision, text)

    def selected(self, ref: EvidenceRef) -> str | None:
        """明确选择的原文不可自动扩展到前后内容。"""
        if not self._valid(ref):
            return None
        return self.messages[ref.message_id].content[ref.start:ref.end]


def cycle_path(proposed: SemanticRelation, current: Iterable[SemanticRelation]) -> list[str]:
    """只看同一类仍有效的边，找一条最短冲突路径。改动时用新边取代旧边。"""
    if proposed.kind not in ACYCLIC:
        return []
    after: defaultdict[str, list[str]] = defaultdict(list)
    for edge in current:
        if edge.id != proposed.id and edge.status == "active" and edge.kind == proposed.kind:
            after[edge.from_id].append(edge.to_id)
    source, target = proposed.from_id, proposed.to_id
    queue = deque([target])
    came_from = {target: target}
    while queue:
        here = queue.popleft()
        if here == source:
            path = [source]
            while path[-1] != target:
                path.append(came_from[path[-1]])
            return [source, *reversed(path)]
        for child in sorted(after[here]):
            if child not in came_from:
                came_from[child] = here
                queue.append(child)
    return []
