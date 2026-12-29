"""每张图保留一份现场。修订号用于并发检查，结构序号用于核对引用。"""

import hashlib
import json
from dataclasses import dataclass, replace
from functools import cached_property
from typing import Literal, Protocol

from domain.figure_specs import Spec, number, params
from domain.lesson import valid_tour

Mode = Literal["auto", "prefer", "off"]
Action = Literal["draft", "patch", "lesson", "repair"]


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
        """图形结构不随调参、案例切换和重放而改变。"""
        data = {k: v for k, v in self.spec.items() if k not in {"programs", "walk", "lesson", "params"}}
        body = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        return hashlib.sha256(body.encode()).hexdigest()[:32]

    @property
    def kind(self) -> str:
        return self.spec["kind"]

    def edit(
        self, action: Action, update: Spec, anchor: tuple[str, int] | None = None, *, replacement: Spec | None = None,
    ) -> "Figure":
        if action == "draft":
            return replace(self, revision=self.revision + 1, state=update)
        version = self.version + 1
        anchors = self.anchors
        if anchor:
            anchors += (Anchor(*anchor, version),)
        state = update
        if action == "patch":
            patched = {**self.state.get("params", {}), **update}
            state = {**self.state, "params": patched}
            if self.spec.get("logic"):
                state = valid_state(self.spec, {k:v for k,v in state.items() if k not in ("tour","time","step")})
        return replace(self, spec=replacement if replacement is not None else self.spec, state=state,
                       version=version, revision=self.revision + 1, anchors=anchors)


@dataclass(frozen=True)
class Instruction:
    text: str
    title: str
    focus: Figure | None = None
    allow_patch: bool = False
    readings: str = ""
    fields: frozenset[str] | None = None


def valid_state(spec: Spec, raw: Spec | None) -> Spec:
    allowed = {"view", "params", "step", "time", "tour"}
    if spec.get("logic", {}).get("series"):
        allowed.add("series")
    if not isinstance(raw, dict) or not raw.keys() <= allowed:
        raise ValueError("请输入图示参数、进度或视角")
    if "params" in raw:
        params(spec, raw["params"], raw.get("series"))
    if "time" in raw:
        number(raw["time"], 0, 1e6)
    if "step" in raw:
        number(raw["step"], 0, 1e6, integer=True)
    if spec.get("logic"):
        from domain.machine import execute
        inputs = {c["key"]:c["initial"] for c in spec["controls"]}
        inputs.update(raw.get("params", {}))
        trace = execute(spec["logic"], inputs, raw.get("series"))
        if "tour" in raw:
            if spec.get("nodes"):
                nodes = {r["id"]: r["node"] for r in spec["logic"]["rules"]}
                ids = [nodes[name] for name, _, _ in trace]
                if any(a != b and [a, b] not in spec["edges"] for a, b in zip(ids, ids[1:])):
                    raise ValueError("运行路径与图解不符")
            spec = {"logic":spec["logic"], "walk":{"steps":[{} for _ in trace]}}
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
    async def fingerprint(self, key: str, request_id: str) -> str | None: ...
    async def insert(self, figure: Figure) -> None: ...
    async def update(
        self, figure: Figure, source: Action, request: tuple[str, str] | None = None,
    ) -> None: ...
