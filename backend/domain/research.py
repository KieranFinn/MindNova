"""受控接入的宿主侧约定。读取和写入分别授予，文本从不携带任何可执行权限。"""
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.mtl import Plan


@dataclass(frozen=True)
class Project:
    id: str
    revision: int
    document: dict
    receipts: list[dict]
    total: int
    links: int


@dataclass(frozen=True)
class ResearchTip:
    revision: int
    total: int
    header: dict
    batch: str
    last_turn: int
    last_time: str


@dataclass(frozen=True)
class Connection:
    id: str
    stream: str
    alias: str
    client: str
    permissions: tuple[str, ...]
    state: str
    expires: datetime
    version: int
    paired: bool


class ResearchStore(Protocol):
    async def lock(self) -> None: ...
    async def listing(self) -> list[dict]: ...
    async def match(self, origin: str) -> bool: ...
    async def get(self, stream: str, at: str | None = None) -> Project: ...
    async def tip(self, stream: str) -> ResearchTip: ...
    async def receipt(self, author: str, request_id: str) -> tuple[str, dict] | None: ...
    async def append(self, project: Project | None, author: str, request_id: str, signature: str,
                     diff: Plan, topics: dict) -> dict: ...
    async def remove(self, stream: str, revision: int) -> None: ...
    async def connections(self) -> list[Connection]: ...
    async def create(self, info: Connection, pairing: str, until: datetime) -> None: ...
    async def update(self, cid: str, state: str) -> None: ...
    async def pair(self, alias: str, pairing: str, secret: str) -> Connection: ...
    async def authenticate(self, alias: str, secret: str) -> Connection: ...
    async def commit(self) -> None: ...
