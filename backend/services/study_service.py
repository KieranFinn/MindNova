"""按需读取当时材料。旧记录不要求重新生成，缺少图时仍可核对题面。"""

from domain.capsule import CAPSULES
from domain.ports import NodeRepository, UnitOfWork
from domain.study import caption
from services.errors import ConflictError, NotFoundError
from services.study_context import StudyContext


class StudyService:
    def __init__(self, study: StudyContext, nodes: NodeRepository, uow: UnitOfWork):
        self.context = study
        self.nodes = nodes
        self.store, self.uow = study.store, uow

    async def policy(self, node_id: str, *, change: bool = False, region_id: str = "",
                     model_version: int | None = None, chat: bool | None = None):
        node = await self.nodes.get_by_id(node_id, for_update=change)
        if not node or node.region_id == CAPSULES or (change and node.region_id != region_id):
            raise NotFoundError("不在此研究区域中。")
        if change:
            if chat and model_version != self.context.version:
                raise ConflictError("当前模型已变化，请核对接收方。")
            await self.store.preferences(node.region_id, self.context.receiver, chat)
            await self.uow.commit()
        settings = await self.context.policy(node)
        return {**vars(settings), "model_version": self.context.version}

    async def detail(self, region_id: str, seq: int) -> dict:
        fact = await self.store.by_seq(region_id, seq)
        if not fact:
            raise NotFoundError("当时的材料已撤回、删除或无法核对版本。")
        result = {"seq": fact.seq, "kind": fact.kind, "title": caption(fact.kind, fact.evidence),
                  "messageId": fact.message_id, "version": fact.version, "actor": fact.actor, "evidence": fact.evidence}
        return result
