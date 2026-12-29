"""原生聊天路径。估算和发送使用同一计划，严格在本机完成上下文准备。"""
from dataclasses import dataclass, replace
from time import perf_counter

from domain.context_excerpt import LocalIndex
from domain.context_policy import Restrictions, STRATEGY, pairs, permitted, select_task, study_links, task_kind
from domain.evidence import content_revision
from domain.figures import Instruction
from domain.message import ContextTrace
from domain.operation import fingerprint_of
from domain.study import StudyChoice
from services.context_manager import ContextManager, ContextPlan
from services.context_select import allocate
from services.errors import ConflictError


@dataclass(frozen=True)
class LocalPlan(ContextPlan):
    notes: tuple[str | None, ...] = ()
    left: tuple[int, ...] = ()
    quoted: tuple[int, ...] = ()
    audit: dict | None = None


def _signature(segments):
    # 范围包含分叉上界、收纳版本和区域。只用作本地校验，不写进提示词。
    return [(n.id, n.region_id, n.adoption_version, n.merge_id,
             sorted((s.source_id, s.through) for s in n.sources if s.through),
             visible[-1].id if visible and n.id != segments[-1][0].id else "")
            for n, visible in segments]


class NativeContext(ContextManager):
    """保留旧版窗口仅供显式对照。应用的聊天和估算装配此策略。"""

    async def _permit(self, node, visible, restrictions, study):
        """引用过的旧问答也要核对来源，避免把后来标为存疑的题带回下一问。"""
        receiver = self.study.receiver if self.study else "local"
        ids = {s for t in visible if t.answer.context for s in t.answer.context.study_seqs}
        allowed = False
        if ids and self.study and study and not study.skip and (await self.study.policy(node)).chat:
            sources = await self.study.store.chat_sources(node.region_id, node.id, ids)
            originals = {t.key: t.answer for t in visible}
            valid = {s for s, f in sources.items() if f.message_id in originals
                     and content_revision(originals[f.message_id].content) == f.source_revision}
            study = replace(study, omitted=tuple(set(study.omitted) | (ids - valid)))
            allowed = True
        return permitted(visible, restrictions, study, allowed, receiver)

    async def plan(self, node_id: str, question: str | None = None, before: int | None = None,
                   instruction: Instruction | None = None, study: StudyChoice | None = None,
                   restrictions: Restrictions = Restrictions()) -> LocalPlan:
        start = perf_counter()
        question = question or ""
        segments = await self._visible_segments(node_id, before)
        node = segments[-1][0]
        openings = await self._openings([n for n, _ in segments])
        visible = pairs(segments)
        receiver = self.study.receiver if self.study else "local"
        permitted_turns, blocked = await self._permit(node, visible, restrictions, study)
        focus = instruction.focus if instruction else None
        if focus and any(anchor.message_id in blocked for anchor in focus.anchors):
            raise ConflictError("所选图示与本次排除的来源冲突，请取消追问图示或恢复该来源。")
        if blocked and openings and self.merge_repo:
            merged = await self.merge_repo.by_results(list(openings))
            if any(q.message_id in blocked for item in merged.values() for quotes in item.quotes.values() for q in quotes):
                raise ConflictError("本次排除涉及必要的融合开头，请改在其他起点提问或恢复来源。")
        task = task_kind(question, bool(focus))
        turns, task, targeted = select_task(permitted_turns, question, task)
        if focus:
            anchor_ids = {anchor.message_id for anchor in focus.anchors}
            targets = [t for t in permitted_turns if t.key in anchor_ids]
            if targets:
                turns = targets
                targeted = {targets[-1].key}
        # 只允许本轮任务选中的本支原件参与个人证据匹配。
        choice = study if turns and task not in ("new", "missing", "literal", "code") else None
        current = []
        if self.study and choice:
            current = [m for t in turns if t.answer.node_id == node_id for m in (t.question, t.answer)]
        protocol = self.instruction_cost(instruction)
        available, material = await self._budget(question, openings, protocol, choice, (node, current))
        if available < 0:
            return LocalPlan(segments, [[] for _ in segments], openings, 0, -available)
        path = _signature(segments)
        scope = fingerprint_of({"strategy": STRATEGY, "receiver": receiver, "path": path, "task": task,
                                "sources": sorted(blocked), "items": restrictions.items,
                                "study": (study.skip, study.omitted, study.focus) if study else None})
        index = LocalIndex(scope)
        selected, available = allocate(self, segments, turns, task, targeted, restrictions, question, available, index)
        if selected.missing:
            return LocalPlan(segments, [[] for _ in segments], openings, 0, selected.missing)
        output = self.output_cost(question, instruction, available)
        items = selected.items
        origins = {t.key: t for t in turns}
        study_versions = {seq: content_revision(text) for seq, text in zip(material.seqs, material.details)}
        for seq, key, revision in material.sources:
            if key in origins:
                items.append({**origins[key].origin("study"), "evidenceSeq": seq, "revision": revision,
                              "studyRevision": study_versions.get(seq)})
        if focus:
            for anchor in focus.anchors:
                if anchor.message_id in origins:
                    items.append({**origins[anchor.message_id].origin("figure"), "figureId": focus.id,
                                  "figureVersion": anchor.version, "figureRevision": focus.revision})
        for owner, (text, merge_id) in openings.items():
            items.append({"kind": "opening", "nodeId": owner, "mergeId": merge_id, "revision": content_revision(text)})
        linked = study_links(visible)
        audit = {
            **({"studyLinked": True} if any(i.get("messageId") in linked or i.get("peerMessageId") in linked
                                           for i in items) else {}),
            "strategy": STRATEGY, "task": task, "receiver": self.study.name if self.study else "本机",
            "receiverKey": receiver, "modelVersion": self.study.version if self.study else 0,
            "outputLimit": self.study.output_limit if self.study else None, "items": items,
            "taskAnchor": turns[0].key if turns else None,
            "promptRevision": content_revision(question),
            "scope": fingerprint_of({"path": path}),
            "summaryCalls": 0, "localHits": index.hits, "localMisses": index.misses,
            "omittedSources": len(restrictions.sources), "omittedItems": len(restrictions.items),
            "filteredTurns": len(visible) - len(turns), "protocolTokens": output + protocol,
            "prepareMs": round((perf_counter() - start) * 1000, 2),
        }
        return LocalPlan(segments, selected.recent, openings, available - output,
                         output_tokens=output, study=material,
                         notes=tuple(selected.notes), left=tuple(selected.left), quoted=tuple(selected.quoted), audit=audit)

    async def _summary_texts(self, plan: LocalPlan):
        return (list(plan.notes),
                tuple(n.title for (n, _), note in zip(plan.segments, plan.notes) if note),
                tuple(n.title for (n, _), left in zip(plan.segments, plan.left) if left))

    async def recheck_scope(self, node_id: str, trace: ContextTrace) -> None:
        audit = trace.audit
        if not audit:
            raise ConflictError("未能确认这一问的来源，请重新发送。")
        segments = await self._visible_segments(node_id)
        if audit["scope"] != fingerprint_of({"path": _signature(segments)}):
            raise ConflictError("准备回答期间路径或收纳状态发生变化，请重新发送。")
        records = {m.id: m for _, visible in segments for m in visible}
        for item in audit["items"]:
            if item["kind"] == "opening":
                openings = await self._openings([n for n, _ in segments])
                if content_revision(openings.get(item["nodeId"], ("", ""))[0]) != item["revision"]:
                    raise ConflictError("融合开头已变化，请重新发送。")
            if "messageId" not in item:
                continue
            for mid, version in ((item["messageId"], item["revision"]), (item["questionId"], item["questionRevision"])):
                parent = records.get(mid)
                if not parent or parent.node_id != item["nodeId"] or content_revision(parent.content) != version:
                    raise ConflictError("本次引用的来源已改变或不可见，请重新发送。")
        if self.study:
            visible = pairs(segments)
            used = {i.get(k) for i in audit["items"] for k in ("messageId", "peerMessageId")}
            if not used.isdisjoint(study_links(visible)):
                _, blocked = await self._permit(segments[-1][0], visible, Restrictions(), StudyChoice())
                if not used.isdisjoint(blocked):
                    raise ConflictError("学习参考权限或来源已变化，请重新发送。")
