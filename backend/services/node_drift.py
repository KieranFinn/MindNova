"""按最新证据确认偏移，分离或撤销时与节点共用同一个事务。"""
from dataclasses import asdict, replace
from uuid import uuid4

from domain.capsule import CAPSULES
from domain.context_policy import pairs
from domain.node import Node, checked_title
from domain.node_basis import Snapshot, scope_of, stamp
from domain.node_drift import DriftConflict, STALE
from domain.operation import fingerprint_of
from services.errors import ConflictError
from services.node_service import NodeService


def eligible(node):
    return (node and node.region_id != CAPSULES and not node.virtual and not node.locked_by
            and not node.merge_id and not node.has_references)


def proposal(node, basis):
    if not eligible(node) or not basis or basis.scope != scope_of(node) or not basis.drift.first:
        return None
    state = basis.drift
    proof = fingerprint_of({"node":node.id, "scope":basis.scope, "message":basis.message,
                            "receiver":basis.receiver, "state":asdict(state)})
    return {"stage":2 if state.second else 1, "proof":proof, "direction":state.direction,
            "event":state.second or state.first, "first":state.first}


def _seal(rows):
    return fingerprint_of({"messages":[(m.id, m.seq, m.role, m.status, m.request_id, m.content) for m in rows]})


async def _check(service, node, store):
    if (not eligible(node) or await service.generation_repo.any_active([node.id])
            or await service.merge_repo.busy([node.id])
            or await store.reviewing(node.id)):
        raise ConflictError("节点正在处理其他任务或归属已变，暂时不能移动。")
    rows = await service.message_repo.get_by_node(node.id)
    if any(r.status == "generating" for r in rows):
        raise ConflictError("请等待回答完成。")
    return rows


class DriftService:
    def __init__(self, nodes: NodeService, store):
        self.nodes = nodes
        self.store = store

    async def status(self, node_id, message):
        basis, _ = await self.nodes.basis.read(node_id)
        if basis and basis.message == message:
            return proposal(await self.nodes.get_node(node_id), basis) or {}

    async def resolve(self, node_id, proof, action):
        work = self.nodes.unit_of_work
        try:
            result = (await self.undo(node_id, proof) if action == "undo"
                      else await self.decide(node_id, proof, action))
            await work.commit()
            return result
        except Exception as exc:
            await work.rollback()
            if isinstance(exc, DriftConflict):
                raise ConflictError(str(exc)) from exc
            raise

    async def decide(self, node_id, proof, action):
        service = self.nodes
        node = await service.node_repo.get_by_id(node_id, for_update=True)
        store = service.basis
        basis, _ = await store.read(node_id)
        item = proposal(node, basis)
        if not item or item["stage"] != 2 or item["proof"] != proof:
            raise ConflictError(STALE)
        rows = await _check(service, node, self.store)
        if not rows or rows[-1].id != basis.message:
            raise ConflictError(STALE)
        if action == "dismiss":
            cleared = replace(basis, drift=basis.drift.clear())
            await self.store.dismiss(node.id, cleared)
            return {"nodeId":node.id}
        turns = pairs([(node, rows)])
        selected = [t for t in turns if t.key in (basis.drift.first, basis.drift.second)]
        if (len(selected) != 2 or len(turns) <= 2 or selected[0].key != basis.drift.first
                or stamp(selected[0]) != basis.drift.first_ref or stamp(selected[1]) not in basis.references):
            raise ConflictError(STALE)
        moving = [m for t in selected for m in (t.question, t.answer)]
        order = [m.seq for m in moving]
        remaining = [r for r in rows if r.seq not in order]
        new = Node.create_root(str(uuid4()), node.region_id, checked_title(basis.drift.direction))
        # 回放只新增结构事件，保留原提问、学习与模型回执。撤销仅允许恢复这一笔，不能指定任意目标。
        seal = fingerprint_of({"source":_seal(remaining), "scope":scope_of(node),
                               "moved":_seal([replace(m, seq=i) for i, m in enumerate(moving, 1)])})
        await service.history.record(node.region_id, "root", new.id, title=new.title, splitFrom=node.id,
                                     splitQuestions=[t.question.id for t in selected], splitSeal=seal, splitOrder=order)
        await service.node_repo.save(new)
        await service.node_repo.place(new, "independent")
        await self.store.move(node, new, moving, [1, 2, 3, 4])
        await self.store.rewind(node, order[0])
        # 不请求模型。只从两轮自身建立新节点的初始笔记，不继承原节点的基线或答题反馈。
        prior = None
        for turn in pairs([(new, await service.message_repo.get_by_node(new.id))]):
            prior = Snapshot(new, turn, basis.receiver, (), prior).advance({"topic":turn.question.content[:50], "match":0})
            await store.advance(new.id, prior)
        await service.node_repo.touch(new.id, new.created_at)
        await service.report_repo.mark_region_stale(node.region_id)
        return {"nodeId":new.id, "undo":seal}

    async def undo(self, node_id, proof):
        service = self.nodes
        node = await service.node_repo.get_by_id(node_id, for_update=True)
        if not eligible(node) or node.parent_id or node.placement != "independent" or node.sources:
            raise ConflictError(STALE)
        receipt = await self.store.receipt(node)
        if receipt.get("splitSeal") != proof or receipt.get("title") != node.title:
            raise ConflictError(STALE)
        dest = await service.node_repo.get_by_id(receipt["splitFrom"])
        if not dest or node.region_id != dest.region_id:
            raise ConflictError(STALE)
        remaining = await _check(service, dest, self.store)
        moving = await _check(service, node, self.store)
        if (fingerprint_of({"source":_seal(remaining), "scope":scope_of(dest), "moved":_seal(moving)}) != proof
                or await self.store.connected(node.id)):
            raise ConflictError("分离后已有新的对话或关联，已保留两边的内容。")
        await service.history.record(node.region_id, "delete", node.id, title=node.title, nodes=[node.id], splitBack=dest.id)
        await self.store.move(node, dest, moving, receipt["splitOrder"])
        await self.store.remove_layout(node.id)
        await service.node_repo.delete(node.id)
        await service.report_repo.mark_region_stale(node.region_id)
        return {"nodeId":dest.id}
