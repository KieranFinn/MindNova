"""生成讲解和恢复是可逆的结构修订。存档保存相应的图、参数、时钟、视角与进度。"""

import hashlib
import json
from dataclasses import dataclass, replace
from functools import cached_property
from typing import Literal, Protocol

from domain.figure_specs import Spec, number, params
from domain.lesson import valid_tour

Mode = Literal["auto", "prefer", "off"]
Action = Literal["draft", "save", "restore"]
Source = Literal["initial", "snapshot", "save", "restore", "patch", "lesson", "repair"]


@dataclass(frozen=True)
class Focus:
    id: str
    revision: int


@dataclass(frozen=True)
class Choice:
    mode: Mode
    focus: Focus | None = None


@dataclass(frozen=True)
class Anchor:
    message_id: str
    slot: int
    version: int


@dataclass(frozen=True)
class Version:
    version: int
    spec: Spec
    state: Spec
    source: Source


@dataclass(frozen=True)
class Figure:
    id: str
    node_id: str
    revision: int
    version: int
    spec: Spec
    state: Spec
    anchors: tuple[Anchor, ...]

    @cached_property
    def framework(self) -> str:
        """图形结构不随调参、另存、案例切换和重放而改变。"""
        data = {k: v for k, v in self.spec.items() if k not in {"programs", "walk", "lesson", "params"}}
        body = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        return hashlib.sha256(body.encode()).hexdigest()[:32]

    @property
    def kind(self) -> str:
        return self.spec["kind"]

    def archive(self, source: Source) -> Version:
        return Version(self.version, self.spec, self.state, source)

    def edit(
        self, action: Action | Literal["patch", "lesson", "repair"], update: Spec,
        current: Version | None = None, anchor: tuple[str, int] | None = None, *, replacement: Spec | None = None,
    ) -> tuple["Figure", list[Version]]:
        """恢复和模型修订都保留原现场，避免还没按存档的调节丢失。"""
        saved: list[Version] = []
        version = self.version
        anchors = self.anchors
        if action == "draft":
            return replace(self, revision=self.revision + 1, state=update), saved
        if current and action in ("patch", "restore", "lesson", "repair") and current.state != self.state:
            version += 1
            saved.append(Version(version, self.spec, self.state, "snapshot"))
        version += 1
        if anchor:
            anchors += (Anchor(*anchor, version),)
        state = update
        if action == "patch":
            patched = {**self.state.get("params", {}), **update}
            state = {**self.state, "params": patched}
        result = replace(self, spec=replacement if replacement is not None else self.spec, state=state,
                         version=version, revision=self.revision + 1, anchors=anchors)
        saved.append(result.archive(action))
        return result, saved


@dataclass(frozen=True)
class Instruction:
    text: str
    title: str
    focus: Figure | None = None
    allow_patch: bool = False
    readings: str = ""
    fields: frozenset[str] | None = None


def valid_state(spec: Spec, raw: Spec | None) -> Spec:
    if not isinstance(raw, dict) or not raw.keys() <= {"view", "params", "step", "time", "tour"}:
        raise ValueError("请输入图示参数、进度或视角")
    if "params" in raw:
        params(spec, raw["params"])
    if "time" in raw:
        number(raw["time"], 0, 1e6)
    if "step" in raw:
        number(raw["step"], 0, 1e6, integer=True)
    if "tour" in raw:
        valid_tour(spec, raw["tour"])
    for data in (raw, raw.get("tour", {})):
        field = "view" if data is raw else "other"
        if field not in data:
            continue
        view = data[field]
        base = {"x", "y", "zoom", "yaw", "pitch", "selected"}
        extras = {"rate", "labels"}
        if not isinstance(view, dict) or not base <= view.keys() <= base | extras:
            raise ValueError("视角信息不完整")
        for key in ("x", "y", "yaw", "pitch"):
            number(view[key], -10, 10)
        number(view["zoom"], .25, 10)
        number(view["selected"], -1, 1e6, integer=True)
        if "rate" in view:
            number(view["rate"], .125, 8)
        if "labels" in view:
            number(view["labels"], 0, 1, integer=True)
    return raw


class FigureStore(Protocol):
    async def get(self, node_id: str, key: str) -> Figure | None: ...
    async def list_for(self, node_id: str) -> list[Figure]: ...
    async def versions(self, figure: Figure, version: int | None = None) -> list[Version]: ...
    async def fingerprint(self, key: str, request_id: str) -> str | None: ...
    async def insert(self, figure: Figure) -> None: ...
    async def update(
        self, figure: Figure, versions: list[Version], request: tuple[str, str] | None = None,
        *, previous_spec: Spec | None = None,
    ) -> None: ...
