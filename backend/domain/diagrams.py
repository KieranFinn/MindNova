"""图示只描述数据。编号和出处是局部的，保存和导出时都按同一份规则核对。"""

import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol

from domain.semantic import EvidenceRef

DiagramKind = Literal["flow", "hierarchy", "comparison", "relation"]
TITLES = {"flow": "流程", "hierarchy": "层级", "comparison": "对照", "relation": "关系"}
MAX_ITEMS = 12
MAX_TEXT = 64
MAX_EDGES = 20
MAX_MESSAGES = 8
MAX_SOURCE = 4800
MAX_CHARS = 12000


@dataclass(frozen=True)
class Diagram:
    id: str
    region_id: str
    node_id: str
    spec: dict[str, Any]
    refs: tuple[EvidenceRef, ...]
    created_at: datetime


class DiagramRepository(Protocol):
    async def save(self, diagram: Diagram) -> None: ...

    async def get(self, key: str) -> Diagram | None: ...

    async def list_by_node(self, node_id: str) -> list[Diagram]: ...


def _text(value: Any, limit: int, empty: bool = False) -> str:
    if not isinstance(value, str) or (not empty and not value.strip()):
        raise ValueError("图中的标题、项目和表格内容都要有文字")
    if len(value) > limit:
        raise ValueError(f"图中文字超过 {limit} 字，请缩短原文或拆成几张图")
    if re.search(r"[\x00-\x08\x0b-\x1f\ud800-\udfff]", value):
        raise ValueError("图示含有无法显示的字符")
    return " ".join(value.split())


def _keys(data: Any, keys: set[str]) -> None:
    if not isinstance(data, dict) or set(data) - keys:
        raise ValueError("图示中包含不支持的字段")


def _id(value: Any) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,32}", value):
        raise ValueError("图示的项目编号不符合要求")
    return value


def _path_checks(kind: DiagramKind, ids: set[str], edges: list[dict[str, str]]) -> None:
    """层级必须是一棵树，流程允许分叉与汇合。关系可以成环，三种图都不能留孤点。"""
    children: defaultdict[str, list[str]] = defaultdict(list)
    adjacent: defaultdict[str, set[str]] = defaultdict(set)
    parents = dict.fromkeys(ids, 0)
    for edge in edges:
        a, b = edge["from"], edge["to"]
        children[a].append(b)
        parents[b] += 1
        adjacent[a].add(b)
        adjacent[b].add(a)
    reached = {next(iter(ids))}
    todo = list(reached)
    while todo:
        fresh = adjacent[todo.pop()] - reached
        todo.extend(fresh)
        reached.update(fresh)
    if reached != ids:
        raise ValueError("有项目没有连到图中，请拆成几张图")
    if kind == "relation":
        return
    roots = [key for key, count in parents.items() if not count]
    if kind == "hierarchy" and (len(roots) != 1 or any(count > 1 for count in parents.values())):
        raise ValueError("层级图每个下级只能有一个上级，整张图只有一个起点")
    seen = 0
    while roots:
        seen += 1
        for child in children[roots.pop()]:
            parents[child] -= 1
            if not parents[child]:
                roots.append(child)
    if seen != len(ids):
        raise ValueError("这张图有环，请改用关系图")


def validate_spec(raw: Any, kind: DiagramKind, allowed: set[str]) -> dict[str, Any]:
    table = kind == "comparison"
    _keys(raw, {"version", "type", "title", "items", "edges"} | ({"columns"} if table else set()))
    if type(raw.get("version")) is not int or raw["version"] != 1 or kind not in TITLES or raw.get("type") != kind:
        raise ValueError("图示版本或图种与本次选择不一致")
    rows = raw.get("items")
    if not isinstance(rows, list) or not 2 <= len(rows) <= MAX_ITEMS:
        raise ValueError(f"一张图需要 2 至 {MAX_ITEMS} 项，请缩小范围或拆成几张图")
    out: dict[str, Any] = {"version": 1, "type": kind, "title": _text(raw.get("title"), 60), "items": [], "edges": []}
    if table:
        columns = raw.get("columns")
        if not isinstance(columns, list) or not 2 <= len(columns) <= 5:
            raise ValueError("对照表需要 2 至 5 个列标题")
        out["columns"] = [_text(column, 24) for column in columns]
        if len(set(out["columns"])) != len(columns):
            raise ValueError("对照表里的列标题重复了")
    ids: set[str] = set()
    for item in rows:
        _keys(item, {"id", "label", "refs"} | ({"cells"} if table else set()))
        key = _id(item.get("id"))
        if key in ids:
            raise ValueError("图示里有重复的项目编号")
        ids.add(key)
        refs = item.get("refs")
        if not isinstance(refs, list) or not 1 <= len(refs) <= MAX_MESSAGES or any(
            not isinstance(ref, str) or ref not in allowed for ref in refs
        ) or len(set(refs)) != len(refs):
            raise ValueError("图示中有找不到或未经确认的出处")
        result = {"id": key, "label": _text(item.get("label"), MAX_TEXT), "refs": list(refs)}
        if table:
            cells = item.get("cells")
            if not isinstance(cells, list) or len(cells) + 1 != len(out["columns"]):
                raise ValueError("对照表的内容与列标题没有一一对齐")
            result["cells"] = [_text(cell, 96) for cell in cells]
        out["items"].append(result)
    links = raw.get("edges", [])
    if not isinstance(links, list) or len(links) > MAX_EDGES or (table and links):
        raise ValueError("图示的连线数量不合适")
    linked = set()
    for edge in links:
        _keys(edge, {"from", "to", "label"})
        a, b = _id(edge.get("from")), _id(edge.get("to"))
        if a not in ids or b not in ids or a == b or (a, b) in linked:
            raise ValueError("图示中有无效或重复的连线")
        linked.add((a, b))
        out["edges"].append({"from": a, "to": b, "label": _text(edge.get("label", ""), 24, empty=True)})
    if not table:
        _path_checks(kind, ids, out["edges"])
    return out
