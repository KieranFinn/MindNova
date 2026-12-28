"""从指定研究版本建立一次显式的本机区域。新批次只在根入口读取，不重写图。"""
import asyncio
from datetime import timedelta
from uuid import uuid4

from domain.datetime_utils import utc_now
from domain.link import Link
from domain.mtl import Invalid, insist, key
from domain.node import Node, checked_title
from domain.ports import RepositoryIntegrityError
from domain.region import Region
from domain.research_region import Outline, ProjectionStore, outline


def _structure(spec: Outline) -> tuple[Region, list[Node]]:
    ids = {p["key"]: str(uuid4()) for p in spec.pages}
    when = utc_now()
    region = Region(str(uuid4()), spec.name, None, ids[spec.pages[0]["key"]], when, last_active_at=when)
    nodes = []
    for i, page in enumerate(spec.pages):
        uid = page["key"]
        parent = ids.get(page["parent"])
        # 与手动拖入相同的层级线；无 through、无 fork、无任何祖先对话读取权。
        links = (Link(parent, ids[uid], "lift"),) if parent else ()
        nodes.append(Node(ids[uid], region.id, parent, checked_title(page["title"]), spec.levels[uid],
                          when + timedelta(microseconds=i), sources=links))
    return region, nodes


class ResearchRegions:
    def __init__(self, store: ProjectionStore):
        self.store = store

    async def create(self, stream: str, body: dict) -> dict:
        stream = key(stream, "stream")
        spec = await asyncio.to_thread(outline, stream, body)
        await self.store.lock()
        try:
            old = await self.store.replay(stream, spec)
            if old:
                await self.store.rollback()
                return old
            source = await self.store.get(stream)
            insist(source.revision == spec.revision, "revision", "来源已有变化，请先核对最新批次", "conflict")
            all_ids = [r["id"] for batch in source.document["batches"] for r in batch["changes"]]
            assignments = [list(page["items"]) for page in spec.pages]
            used = {item for group in assignments for item in group}
            insist(used <= set(all_ids), "items", "条目不属于指定研究版本")
            assignments[0].extend(uid for uid in all_ids if uid not in used)
            region, nodes = _structure(spec)
            result = {"regionId": region.id, "rootId": region.root_node_id, "nodeCount": len(nodes),
                      "itemCount": source.total, "sourceCount": len(spec.sources)}
            await self.store.create_map(stream, spec, region, nodes, assignments, result)
            await self.store.commit()
            return result
        except RepositoryIntegrityError:
            await self.store.rollback()
            raise Invalid("研究区域", "结构无法保存，请核对当前区域", "conflict")
        except BaseException:
            await self.store.rollback()
            raise

    async def counts(self, region_id: str) -> dict[str, int]:
        return await self.store.counts(region_id)

    async def read(self, region_id: str, node_id: str) -> dict:
        # 在同一只读快照中取出绑定、原文和当前版本，避免把已经撤回的来源与新区域拼起来。
        try:
            section = await self.store.section(key(region_id, "regionId"), key(node_id, "nodeId"))
            if not section:
                return {"linked": False}
            batches = section.pop("batches")
            through = section.pop("boundRevision")
            selected = section.pop("assigned")
            # 旧专题只接受建图时已经存在的来源，后来新增的批次在根目录呈现一次。
            index = {row["id"]: row for batch in batches[:through] for row in batch["changes"]}
            insist(all(uid in index for uid in selected), "研究", "节点出处不完整", "unavailable")
            items = [index[uid] for uid in selected]
            if node_id == section["rootId"]:
                items.extend(row for b in batches[through:] for row in b["changes"])
            return {**section, "linked": True, "regionId": region_id, "nodeId": node_id, "items": items}
        finally:
            await self.store.rollback()
