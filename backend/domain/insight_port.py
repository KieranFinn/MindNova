"""本机观察和用户反馈。只有本人当前已完成的问题可以形成学习关联。"""
from dataclasses import dataclass
from typing import Protocol

from domain.insights import Assessment
from domain.node import Node
from domain.message import Message
from domain.study import StudyFact


@dataclass(frozen=True)
class Trace:
    token: str
    scope: str
    refs: tuple[int, ...]
    kind: str
    hidden: str | None
    through: int
    status: str
    answer_id: str | None
    completed_seq: int | None
    edited: bool


@dataclass(frozen=True)
class Reading:
    observe: bool
    enabled: bool
    through: int
    items: list[Assessment]
    facts: dict[int, StudyFact]
    traces: dict[str, list[Trace]]
    candidate: Assessment | None


class InspirationLink(Protocol):
    async def link(self, node: Node, token: str, question: Message, through: int) -> None: ...
    async def complete(self, node: Node, question_id: str, answer_id: str) -> None: ...


class InsightStore(Protocol):
    async def snapshot(self, node: Node, *, through: int | None = None) -> Reading: ...
    async def configure(self, region_id: str, observe: bool | None, enabled: bool | None) -> None: ...
    async def note(self, node: Node, reading: Reading, item: Assessment, action: str) -> None: ...
