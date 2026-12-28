"""图结构沿用正式区域与节点仓库。原文按来源存一份，多个节点按位置引用。"""
import json

from sqlalchemy import func, insert, or_, select, text
from sqlalchemy.exc import IntegrityError, OperationalError

from domain.mtl import Invalid, canonical, insist
from domain.node import Node
from domain.region import Region
from domain.research_region import Outline
from infra.db import DBNode, DBRegion
from infra.repositories.research import ResearchRepository
from infra.repositories.structure import NodeRepository, RegionRepository
from infra.research_schema import DBBatch, DBResearch
from infra.research_region_schema import (
    DBResearchMap as Binding, DBResearchOriginal as Original, DBResearchRef as Ref, DBResearchSection as Section,
)


class ResearchRegionRepository(ResearchRepository):
    async def rollback(self):
        await self.db.rollback()

    async def replay(self, stream: str, spec: Outline) -> dict | None:
        rows = list(await self.db.scalars(select(Binding).where(or_(
            Binding.request_id == spec.request, Binding.stream == stream))))
        if not rows:
            return None
        insist(len(rows) == 1 and rows[0].request_id == spec.request and rows[0].stream == stream and
               rows[0].signature == spec.signature, "绑定", "来源已生成区域或请求编号已被占用", "conflict")
        receipt = json.loads(rows[0].receipt)
        # 仍是原创建回执；旧入口若已删除，不让重试再定位到失效节点。
        return {**receipt, "rootId": rows[0].root_id}

    async def create_map(self, stream: str, spec: Outline, region: Region, nodes: list[Node],
                         assignments: list[list[str]], receipt: dict) -> None:
        try:
            await RegionRepository(self.db).save(region)
            repo = NodeRepository(self.db)
            for node in sorted(nodes, key=lambda n: n.depth):
                await repo.save(node)
            await self.db.execute(insert(Binding).values(
                region_id=region.id, root_id=region.root_node_id, stream=stream, revision=spec.revision,
                request_id=spec.request, signature=spec.signature, receipt=canonical(receipt)))
            await self.db.execute(insert(Section), [
                {"region_id": region.id, "node_id": node.id, "summary": page["summary"], "items": canonical(items)}
                for node, page, items in zip(nodes, spec.pages, assignments, strict=True)])
            if spec.sources:
                await self.db.execute(insert(Original), [
                    {"region_id": region.id, "source_key": s["key"], "content": canonical(s)}
                    for s in spec.sources])
                pending = []
                for node, page in zip(nodes, spec.pages, strict=True):
                    for i, source_key in enumerate(page["sources"]):
                        pending.append({"node_id": node.id, "ordinal": i, "region_id": region.id, "source_key": source_key})
                        if len(pending) >= 512:
                            await self.db.execute(insert(Ref), pending)
                            pending = []
                if pending:
                    await self.db.execute(insert(Ref), pending)
        except (IntegrityError, OperationalError):
            raise Invalid("研究区域", "保存未完成，请按原请求编号重试", "conflict")

    async def counts(self, region_id: str) -> dict[str, int]:
        # 不读取原文、摘录或目标编号。根目录额外显示建立目录后新追加的批次。
        select_counts = (select(Section.node_id, func.json_array_length(Section.items), Binding.root_id,
                                DBResearch.total - DBBatch.total)
                         .join(Binding, Binding.region_id == Section.region_id)
                         .join(DBResearch, DBResearch.id == Binding.stream)
                         .join(DBBatch, (DBBatch.stream == Binding.stream) & (DBBatch.revision == Binding.revision))
                         .where(Section.region_id == region_id))
        return {key: count + (extra if key == root else 0)
                for key, count, root, extra in await self.db.execute(select_counts)}

    async def section(self, region_id: str, node_id: str) -> dict | None:
        await self.db.execute(text("BEGIN"))
        used = (DBNode.id == Section.node_id) & (DBNode.region_id == Section.region_id)

        # 同一条查询只取当前页的标题、绑定与总数。避免逐次请求全区计数或解析接入凭据。
        def count(table):
            return (select(func.count()).select_from(table).where(table.region_id == region_id)
                    .correlate(None).scalar_subquery())

        query = (select(Binding.root_id, Binding.stream, Binding.revision, DBNode.title, Section.summary, Section.items,
                        DBResearch.revision, DBResearch.head, DBResearch.total, count(Section), count(Original))
                 .select_from(Binding).join(DBRegion, DBRegion.id == Binding.region_id)
                 .join(Section, Binding.region_id == Section.region_id).join(DBNode, used)
                 .outerjoin(DBResearch, DBResearch.id == Binding.stream)
                 .where(Binding.region_id == region_id, Section.node_id == node_id))
        row = (await self.db.execute(query)).one_or_none()
        if not row:
            return None
        root, stream, bound, title, summary, assigned, revision, head, total, nodes, originals = row
        insist(revision and 1 <= bound <= revision, "研究", "绑定版本不可用", "unavailable")
        query = (select(DBBatch.content).where(DBBatch.stream == stream, DBBatch.revision <= revision)
                 .order_by(DBBatch.revision))
        batches = [json.loads(s) for s in await self.db.scalars(query)]
        insist(len(batches) == revision and batches[-1]["batchId"] == head, "研究", "来源不完整", "unavailable")
        related = (Original.region_id == Ref.region_id) & (Original.source_key == Ref.source_key)
        query = (select(Original.content).join(Ref, related)
                 .where(Ref.region_id == region_id, Ref.node_id == node_id).order_by(Ref.ordinal))
        sources = [json.loads(s) for s in await self.db.scalars(query)]
        query = (select(DBNode.id, DBNode.title, Section.summary).join(Section, used)
                 .where(DBNode.region_id == region_id, DBNode.parent_id == node_id).order_by(DBNode.created_at, DBNode.id))
        children = [{"id": k, "title": t, "summary": s} for k, t, s in await self.db.execute(query)]

        return {"rootId": root, "streamId": stream, "boundRevision": bound, "revision": revision, "head": head,
                "nodeCount": nodes, "sourceCount": originals, "itemCount": total, "batches": batches,
                "title": title, "summary": summary, "assigned": json.loads(assigned),
                "children": children, "sources": sources}
