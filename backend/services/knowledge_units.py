"""只读学习记录。按节点可见范围回看练习与实验，不触发模型或写入记录。"""
from domain.capsule import CAPSULES
from domain.mkl_material import add_material
from domain.evidence import content_revision
from services.errors import ConflictError, NotFoundError
from services.visibility import visible_segments

_BAD = (KeyError, TypeError, IndexError, ValueError, ArithmeticError, RecursionError, AttributeError)
_EVENT_LIMIT = 160
_UNIT_LIMIT = 100


class KnowledgeUnits:
    def __init__(self, nodes, messages, events, materials):
        self.nodes = nodes
        self.messages = messages
        self.events = events
        self.materials = materials

    async def read(self, node_id: str, region_id: str) -> dict:
        for _ in range(2):
            start = await self.events.watermark(region_id)
            result = await self._snapshot(node_id, region_id)
            if start == await self.events.watermark(region_id):
                return result
        raise ConflictError("学习材料正在更新，请重新读取。")

    async def _snapshot(self, node_id: str, region_id: str) -> dict:
        path = await visible_segments(self.nodes, self.messages, node_id)
        if (not path or path[-1][0].id != node_id or path[-1][0].virtual or region_id == CAPSULES
                or any(node.region_id != region_id for node, _ in path)):
            raise NotFoundError("学习记录的范围已经变化。")
        messages = {m.id: m for _, part in path for m in part if m.status == "completed" and m.role == "assistant"}
        events = await self.events.recent(
            region_id, node_id=node_id, limit=_EVENT_LIMIT + 1,
            kinds=("practice.answered", "studio.prediction"),
        )
        clipped = len(events) > _EVENT_LIMIT
        events = events[:_EVENT_LIMIT]
        values = []
        if events:
            try:
                materials, limited = await self.materials.read(events, messages)
                values = add_material(materials, node_id)
                clipped |= limited
            except _BAD:
                # 损坏的旧练习不能妨碍其余实验记录回看。
                clipped = True
            for fact in events:
                if fact.kind != "studio.prediction" or fact.actor != "user":
                    continue
                source = messages.get(fact.message_id)
                if not source or source.node_id != fact.node_id or content_revision(source.content) != fact.source_revision:
                    continue
                data = fact.evidence
                if not all(isinstance(data.get(k), str) for k in ("question","chosen","expected","reason")):
                    continue
                values.append(dict(id=fact.operation_id, version=1, nodeId=fact.node_id, kind="实验记录",
                    claim=data["question"], examples=[f'当时选择「{data["chosen"]}」，图中答案「{data["expected"]}」。{data["reason"]}'],
                    origin="个人预测", sources=[dict(nodeId=fact.node_id, messageId=fact.message_id,
                    sourceRevision=fact.source_revision)], links=[], evidenceSeqs=[fact.seq]))
            values.sort(key=lambda item: max(item["evidenceSeqs"], default=0), reverse=True)
        return {"schemaVersion": 1, "units": values[:_UNIT_LIMIT], "truncated": clipped or len(values) > _UNIT_LIMIT}
