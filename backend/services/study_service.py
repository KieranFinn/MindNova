"""按需读取当时材料。旧记录不要求重新生成，缺少图时仍可核对题面。"""
from dataclasses import replace

from domain.capsule import CAPSULES
from domain.casewalk import normalize_walk
from domain.figures import FigureStore
from domain.ports import NodeRepository, UnitOfWork
from domain.practice import PracticeStore
from domain.practice_case import CaseStore
from domain.study import StudyFact, caption
from services.errors import ConflictError, NotFoundError
from services.study_context import StudyContext


class StudyService:
    def __init__(self, study: StudyContext, nodes: NodeRepository, figures: FigureStore,
                 practices: PracticeStore, cases: CaseStore, uow: UnitOfWork):
        self.context = study
        self.nodes, self.figures, self.practices, self.cases = nodes, figures, practices, cases
        self.store, self.uow = study.store, uow

    async def policy(self, node_id: str, *, change: bool = False, region_id: str = "",
                     model_version: int | None = None, chat: bool | None = None, cards: bool | None = None):
        node = await self.nodes.get_by_id(node_id, for_update=change)
        if not node or node.region_id == CAPSULES or (change and node.region_id != region_id):
            raise NotFoundError("不在此研究区域中。")
        if change:
            if chat and model_version != self.context.version:
                raise ConflictError("当前模型已变化，请核对接收方。")
            await self.store.preferences(node.region_id, self.context.receiver, chat, cards)
            await self.uow.commit()
        settings = await self.context.policy(node)
        return {**vars(settings), "model_version": self.context.version}

    async def detail(self, region_id: str, seq: int) -> dict:
        fact = await self.store.by_seq(region_id, seq)
        if not fact:
            raise NotFoundError("当时的材料已撤回、删除或无法核对版本。")
        result = {"seq": fact.seq, "kind": fact.kind, "title": caption(fact.kind, fact.evidence),
                  "messageId": fact.message_id, "version": fact.version, "actor": fact.actor, "evidence": fact.evidence}
        if fact.evidence.get("figureId"):
            try:
                result["figure"] = await self._figure(fact)
            except (TypeError, ValueError, AttributeError, KeyError, IndexError, RecursionError, ArithmeticError):
                result["figure"] = None
            if not await self.store.by_seq(region_id, seq):
                raise NotFoundError("这份材料已经移走。")
        return result

    async def _figure(self, fact: StudyFact) -> dict | None:
        e = fact.evidence
        key, version = e.get("figureId"), e.get("figureVersion")
        if not isinstance(key, str) or type(version) is not int:
            return None
        base = await self.figures.get(fact.node_id, key)
        if not base or not any(a.message_id == fact.message_id and a.version <= version for a in base.anchors):
            return None
        stored = await self.figures.versions(base, version)
        if not stored:
            return None
        old = stored[0]
        archived = replace(base, spec=old.spec, state=old.state, version=version)
        if e.get("framework") and archived.framework != e["framework"]:
            return None
        spec = old.spec
        if case_id := e.get("caseId"):
            practice = await self.practices.get(fact.node_id, e.get("practiceId") or fact.subject_id)
            if not practice or practice.message_id != fact.message_id:
                return None
            rows = await self.cases.cases(practice, case_id)
            if len(rows) != 1 or rows[0].framework != archived.framework or rows[0].figure_id != key:
                return None
            spec = {**spec, "walk": normalize_walk(spec, rows[0].walk)}
        state = e.get("state")
        if not isinstance(state, dict):
            state = old.state if not e.get("caseId") else {"params": spec.get("walk", {}).get("baseline", {})}
        return {"version": version, "spec": spec, "state": state, "focus": e.get("caseStep")}
