"""本机、单节点的知识变化读者。与聊天授权和区域综合报告分别启停。"""
from datetime import timezone

from domain.capsule import CAPSULES
from domain.insights import STRATEGY, WINDOW, Assessment, anchor, common_clue
from domain.practice_evidence import distinct, fresh, group
from domain.insight_port import InsightStore, Reading, Trace
from domain.ports import NodeRepository, UnitOfWork
from services.errors import ConflictError, NotFoundError


def _followup(item: Assessment, action: Trace, reading: Reading) -> dict:
    result = {"messageId": action.answer_id, "seq": action.completed_seq, "edited": action.edited,
              "result": "追问已完成，还没有可比较的后续尝试。", "evidence": []}
    if not action.completed_seq:
        return result
    previous = [reading.facts[k] for k in action.refs if k in reading.facts]
    subsequent = [f for f in reading.facts.values() if f.seq > action.completed_seq and group(f) == item.scope]
    earlier = [f for f in previous if f.kind == "practice.answered" and group(f) == item.scope]
    if len(previous) != len(action.refs) or len(earlier) < 2:
        result["result"] = "当时的依据目前无法核对。"
        return result
    if any(f.kind == "practice.disputed" for f in subsequent):
        result["result"] = "后续有题目标记为存疑，暂不作判断。"
        return result
    answers = [f for f in subsequent if f.kind == "practice.answered"
               and all(distinct(f, a) for a in earlier) and any(common_clue(f, a) is not None for a in earlier)]
    if answers:
        # 读缓存时，新增材料和缓存命中材料的迭代次序可能与提交次序相反。
        latest = max(answers, key=lambda f: f.seq)
        e = latest.evidence
        if not fresh(latest):
            result["result"] = "有后续尝试，还不能作为独立应用的依据。"
        elif e["correct"] == e["choice"]:
            result["result"] = "追问之后，另一题首次独立答对。"
        else:
            result["result"] = "另一题首次独立尝试仍与题解不同，可对照两次条件。"
        previous.append(latest)
    result["evidence"] = [anchor(f) for f in previous]
    return result


def _observation(item: Assessment, reading: Reading) -> dict:
    traces = reading.traces.get(item.scope, [])
    rejected = any(t.hidden == "reject" and t.kind == item.state for t in traces)
    action = next((t for t in traces if t.completed_seq and t.completed_seq <= reading.through), None)
    return {"token": item.token, "topic": item.topic, "messageId": item.source, "state": item.state,
            "observed": item.observed, "inference": "" if rejected else item.inference,
            "check": "" if rejected else item.check, "rejected": rejected, "strategy": STRATEGY,
            "evidence": [anchor(f) for f in item.support], "counter": [anchor(f) for f in item.counter],
            "through": item.latest, "followUp": _followup(item, action, reading) if action else None}


def _idea(item: Assessment | None):
    if not item:
        return None
    expiry = (item.at + WINDOW).replace(tzinfo=timezone.utc)
    return {"token": item.token, "topic": item.topic, "title": item.title, "prompt": item.prompt, "check": item.check,
            "why": item.observed + item.inference, "kind": item.state, "expiresAt": expiry.isoformat(),
            "evidence": [anchor(f) for f in item.support]}


class InsightService:
    def __init__(self, store: InsightStore, nodes: NodeRepository, uow: UnitOfWork):
        self.store, self.nodes, self.uow = store, nodes, uow

    async def _node(self, node_id: str, region: str, *, lock: bool = False):
        node = await self.nodes.get_by_id(node_id, for_update=lock)
        if not node or node.region_id != region or region == CAPSULES or node.virtual:
            raise NotFoundError("当前区域没有这份学习材料。")
        return node

    async def read(self, node_id: str, region: str, *, full: bool = False) -> dict:
        node = await self._node(node_id, region)
        reading = await self.store.snapshot(node)
        current = await self._node(node_id, region)
        if current.adoption_version != node.adoption_version or node.locked_by != current.locked_by:
            raise ConflictError("所属位置已变化，请重新打开。")
        if full:
            return {"through": reading.through, "enabled": reading.enabled, "observe": reading.observe,
                    "observations": [_observation(i, reading) for i in reading.items]}
        return {"through": reading.through, "enabled": reading.enabled and reading.observe and not node.locked_by,
                "candidate": _idea(reading.candidate)}

    async def configure(self, node_id: str, region: str, observe: bool | None, enabled: bool | None):
        await self._node(node_id, region, lock=True)
        await self.store.configure(region, observe, enabled)
        await self.uow.commit()

    async def note(self, node_id: str, region: str, token: str, action: str):
        node = await self._node(node_id, region, lock=True)
        reading = await self.store.snapshot(node)
        current = reading.candidate
        if action in ("reject", "restore"):
            current = next((i for i in reading.items if i.token == token), None)
        if not current or current.token != token:
            raise ConflictError("这条灵感的依据已变化。")
        await self.store.note(node, reading, current, action)
        await self.uow.commit()
