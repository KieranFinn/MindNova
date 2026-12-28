"""区域只掌管普通结构。摘录、进展和出处只能沿本机研究绑定读取。"""
from dataclasses import dataclass
from typing import Protocol

from domain.mtl import decode_object, digest, fields, insist, integer, key, word
from domain.node import Node, checked_title
from domain.region import Region, checked_name
from domain.research import ResearchStore

MAX_BYTES = 4 * 1024 * 1024


def decode_projection(raw: bytes) -> dict:
    return decode_object(raw, MAX_BYTES, "超过 4 MiB")


@dataclass(frozen=True)
class Outline:
    request: str
    signature: str
    revision: int
    name: str
    pages: list[dict]
    sources: list[dict]
    levels: dict[str, int]


def _label(value, path, check):
    name = check(word(value, path, 20))
    insist(not any(c in value for c in "\r\n\t"), path, "名称请写在一行")
    return name


def _keys(seq, path):
    insist(isinstance(seq, list), path, "需要列表")
    ids = {key(v, path) for v in seq}
    insist(len(ids) == len(seq), path, "同一节点重复引用")
    return ids


def outline(stream: str, body: dict) -> Outline:
    fields(body, "requestId revision name nodes sources")
    request = key(body["requestId"], "requestId")
    revision = integer(body["revision"], "revision", 1)
    name = _label(body["name"], "name", checked_name)
    pages, sources = body["nodes"], body["sources"]
    insist(isinstance(pages, list) and 1 <= len(pages) <= 160, "nodes", "需要 1–160 个节点")
    insist(isinstance(sources, list) and len(sources) <= 2048, "sources", "最多 2048 条来源")
    available, assigned = set(), set()
    for i, source in enumerate(sources):
        path = f"sources[{i}]"
        fields(source, "key turn role kind text", path)
        uid = key(source["key"], path)
        insist(uid not in available, path, "来源编号重复")
        available.add(uid)
        integer(source["turn"], path + ".turn", 1)
        insist(source["role"] in ("user", "assistant"), path, "未知发言者")
        insist(source["kind"] in ("message", "progress", "attachment"), path, "未知来源类型")
        word(source["text"], path + ".text", 40000)
    parents = {}
    for i, page in enumerate(pages):
        path = f"nodes[{i}]"
        fields(page, "key parent title summary items sources", path)
        uid = key(page["key"], path)
        insist(uid not in parents, path, "节点编号重复")
        if i:
            key(page["parent"], path + ".parent")
        else:
            insist(page["parent"] is None, path, "首节点必须是根")
        parents[uid] = page["parent"]
        _label(page["title"], path + ".title", checked_title)
        word(page["summary"], path + ".summary", 2000)
        _keys(page["items"], path + ".items")
        ids = _keys(page["sources"], path + ".sources")
        insist(ids <= available, path, "原文引用不存在")
        assigned.update(ids)
    insist(available == assigned, "sources", "有原文没有归到任何节点")
    levels = {pages[0]["key"]: 0}
    for uid in parents:
        chain = []
        while uid not in levels:
            insist(uid in parents and uid not in chain, "nodes", "父级缺失或成环")
            chain.append(uid)
            uid = parents[uid]
        for child in reversed(chain):
            levels[child] = levels[uid] + 1
            uid = child
    return Outline(request, digest([stream, body]), revision, name, pages, sources, levels)


class ProjectionStore(ResearchStore, Protocol):
    async def replay(self, stream: str, spec: Outline) -> dict | None: ...
    async def create_map(self, stream: str, spec: Outline, region: Region, nodes: list[Node],
                         assignments: list[list[str]], receipt: dict) -> None: ...
    async def counts(self, region_id: str) -> dict[str, int]: ...
    async def section(self, region_id: str, node_id: str) -> dict | None: ...
    async def rollback(self) -> None: ...
