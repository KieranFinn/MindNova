"""知识区只读投影与单条可撤销关系。读路径不触发模型、不拆卡落库、不写学习事实。"""
from dataclasses import dataclass, replace
from uuid import uuid4

from domain.capsule import CAPSULES
from domain.evidence import content_revision
from domain.mkl import RELATIONS, SCHEMA, Relation, SourceVersion, Unit, active_edges, fold_links, from_card, would_cycle
from domain.mkl_material import add_material
from domain.ports import RepositoryIntegrityError
from services.visibility import visible_segments
from services.errors import ConflictError, InvalidReferenceError, NotFoundError, assert_unlocked

_BAD = (KeyError, TypeError, IndexError, ValueError, ArithmeticError, RecursionError, AttributeError)


@dataclass
class Scope:
    units: dict[str, Unit]
    relations: list[Relation]
    messages: dict
    order: dict[str,int]


class KnowledgeUnits:
    def __init__(self, editor):
        self.editor = editor
        self.changes = editor.changes

    async def _visible(self, node_id: str, region_id: str) -> Scope:
        path = await visible_segments(self.editor.nodes,self.editor.messages,node_id)
        if (not path or path[-1][0].id != node_id or path[-1][0].virtual or region_id == CAPSULES
                or any(node.region_id != region_id for node,_ in path)):
            raise NotFoundError("当前知识范围已经变化。")
        nodes = [n for n,_ in path]
        messages = {m.id:m for _,part in path for m in part if m.status=="completed" and m.role=="assistant"}
        cards = [c for c in await self.editor.knowledge.list_visible(nodes)
                 if c.region_id==region_id and c.source_message_id in messages
                 and messages[c.source_message_id].node_id == c.node_id]
        # 只读正式卡当时的正文，包含没有任何新版记录的旧卡。
        cards.reverse()
        versions = await self.changes.unit_versions(cards)
        limits = await self.changes.limits(nodes)
        units, order = {}, {}
        for card in cards:
            version = versions.get(card.id,SourceVersion("legacy",card.version,0))
            for unit in from_card(card,messages[card.source_message_id],version):
                units[unit.id] = unit
                order[unit.id] = version.seq
        records = await self.changes.unit_edges(region_id,[c.id for c in cards])
        visible = active_edges(records,units,limits)
        for edge in visible:
            order[edge.source_unit] = max(order[edge.source_unit],edge.seq)
        return Scope(units,visible,messages,order)

    async def read(self, node_id: str, region_id: str) -> dict:
        pending = await self.changes.local_pending(region_id,node_id)
        start = await self.editor.events.watermark(region_id)
        result = await self._snapshot(node_id,region_id)
        through = await self.editor.events.watermark(region_id)
        if through != start:
            result = await self._snapshot(node_id,region_id)
            if through != await self.editor.events.watermark(region_id):
                raise ConflictError("学习材料正在更新，请重新读取。")
        result["maintenancePending"] = pending
        return result

    async def _snapshot(self, node_id: str, region_id: str) -> dict:
        scope = await self._visible(node_id,region_id)
        events = await self.editor.events.recent(region_id,node_id=node_id,limit=161,
                        kinds=("practice.answered","practice.case","figure.experiment"))
        extras, clipped = [], len(events)>160
        if events:
            try:
                materials, limited = await self.changes.unit_material(events[:160],scope.messages)
                extras = add_material(scope.units,materials,node_id)
                clipped |= limited
            except _BAD:
                # 旧版损坏的图示或题目不能让正式卡消失。
                clipped = True
        fold_links(scope.units,scope.relations)
        values = [u.presentation for u in scope.units.values()] + extras
        values.sort(key=lambda item:max([scope.order.get(item["id"],0),*item["evidenceSeqs"]]), reverse=True)
        # 前端只接收本次可见的端点。不把另一条分支的隐藏关系数量当成提示。
        selected = values[:100]
        selected_keys = {u["id"] for u in selected}
        for unit in selected:
            unit["relations"] = [r for r in unit["relations"] if r["targetId"] in selected_keys]
        return {"schemaVersion":SCHEMA,"units":selected,"truncated":clipped or len(values)>100}

    async def connect(self,node_id: str,region_id: str,unit_id: str,version: int,
                      target_id: str,target_version: int,kind: str,remove: bool = False,
                      *,accepted: bool = False) -> None:
        if kind not in RELATIONS or unit_id==target_id:
            raise InvalidReferenceError("请选择两项不同的知识和有效的关联方式。")
        node = await self.editor.nodes.get_by_id(node_id,for_update=True)
        if not node or node.region_id != region_id or node.virtual or region_id==CAPSULES:
            raise NotFoundError("当前知识范围已经变化。")
        assert_unlocked(node)
        scope = await self._visible(node_id,region_id)
        source, target = scope.units.get(unit_id),scope.units.get(target_id)
        # 采纳只会指向整卡。多主张卡没有同名的单元，留给用户手选，不猜测端点。
        if accepted and (not source or not target):
            return
        if (not source or not target or not source.allowed or not target.allowed or source.card.node_id != node.id
                or source.card.version != version or target.card.version != target_version or source.card.locked):
            raise ConflictError("知识单元已变化、已锁定或不在当前范围，请重新核对。")
        exists = any(r.source_unit==unit_id and r.target_unit==target_id and r.relation==kind
                     for r in scope.relations)
        if exists == (not remove):
            return
        if not remove and kind=="depends" and would_cycle(scope.relations,unit_id,target_id):
            raise InvalidReferenceError("这会让前置条件互相依赖，请核对方向。")
        edge = Relation(source.card.id,source.id,source.content_version,target.card.id,target.id,
                        target.content_version,kind,"accepted" if accepted else "manual",remove)
        message = scope.messages[source.card.source_message_id]
        try:
            # 事件只说明进行过哪种操作，另一端始终经过单元可见性检查后才读取。
            seq = await self.editor.events.record(
                region_id=region_id,node_id=node_id,message_id=message.id,source_revision=content_revision(message.content),
                kind="card.unlinked" if remove else "card.related",subject_id=source.card.id,version=version,
                operation_id=str(uuid4()),evidence={"title":"撤回关联" if remove else "关联知识",
                "relation":kind,"sourceUnit":unit_id,"schemaVersion":SCHEMA})
            await self.changes.save_edge(region_id,node_id,replace(edge,seq=seq))
            if not accepted:
                await self.editor.uow.commit()
        except RepositoryIntegrityError as error:
            await self.editor.uow.rollback()
            raise ConflictError("这条关联已经变动，请刷新后再试。") from error
