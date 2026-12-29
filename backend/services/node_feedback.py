"""只把本机复核通过的同节点练习归纳为短观察。普通聊天授权不能交给另一条 API。"""
from dataclasses import dataclass

from domain.context_policy import STRATEGY, Restrictions, Turn, permitted, study_links
from domain.evidence import content_revision
from domain.operation import fingerprint_of
from domain.practice_evidence import changes, fresh, topic_key
from domain.study import LearningSignal, StudyChoice, StudyFact
from services.errors import ConflictError
from services.study_context import POLICY, StudyContext, study_line


@dataclass(frozen=True)
class Feedback:
    linked: frozenset[str] = frozenset()
    allowed: frozenset[str] = frozenset()
    observations: tuple[LearningSignal, ...] = ()
    revision: str = ""


def _signals(items: list[StudyFact]):
    """每个考点只取最新一次可解释的变化，不重复计题，也不推测能力。"""
    trends = {topic_key(last): (last.seq, label) for label, _, last in changes(items)}
    result = {}
    for row in sorted(items, key=lambda f: f.seq, reverse=True):
        topic = topic_key(row)
        if not topic[-1] or topic in result:
            continue
        evidence = row.evidence
        seq, label = trends.get(topic, (None, ""))
        if row.seq != seq:
            if row.kind == "practice.hint" or evidence.get("assistance") == "hint":
                label = "有提示，待独立验证"
            elif row.kind == "practice.revealed" or evidence.get("assistance") == "revealed":
                label = "看过解析，待独立验证"
            elif evidence.get("assistance") == "retry" or evidence.get("attempt") != 1:
                label = "同题复练"
            elif fresh(row) and type(evidence.get("choice")) is int and type(evidence.get("correct")) is int:
                label = "单题独立答对，待再验证" if evidence["choice"] == evidence["correct"] else "本题有偏差，待核对"
            else:
                label = "单题作答，待验证"
        result[topic] = str(evidence.get("concept", ""))[:90], label
        if len(result) == 4:
            break
    return result


def _confirmed(turn, study, rows, sources, omitted):
    trace = turn.answer.context
    audit = trace.audit or {}
    limits = trace.restrictions or {}
    if (audit.get("strategy") != STRATEGY or audit.get("receiverKey") != study.receiver
            or audit.get("modelVersion") != study.version or audit.get("status") != "completed"
            or trace.reference_ids or trace.knowledge_ids or trace.merge_ids or limits.get("skipStudy")):
        return False
    if not trace.study_seqs:
        return True
    refs = {i.get("evidenceSeq"): i for i in audit.get("items", ()) if i.get("kind") == "study"}
    if (trace.study_policy != POLICY or not trace.study_cutoff or set(refs) != set(trace.study_seqs)
            or omitted.intersection(refs) or set(limits.get("omitStudy", ())).intersection(refs)):
        return False
    for seq, item in refs.items():
        row = rows.get(seq)
        src = sources.get(item.get("messageId"))
        if (not row or not row.kind.startswith("practice.") or not src or row.message_id != src.key or seq > trace.study_cutoff
                or src.answer.seq >= turn.answer.seq or src.answer.node_id != row.node_id
                or row.source_revision != item.get("revision")
                or any(item.get(k) != v for k, v in src.origin("study").items())
                or content_revision(study_line(row)) != item.get("studyRevision")):
            return False
    return True


async def _receipt(node, turns: list[Turn], receiver: str, study: StudyContext | None) -> Feedback:
    links = study_links(turns)
    target = turns[-1]
    if target.key not in links:
        return Feedback(frozenset(links))
    denied = ConflictError("本轮引用了另行授权的资料，已跳过预测。")
    limits = target.answer.context.restrictions or {}
    if (not receiver.startswith("local:") or not study or limits.get("skipStudy")
            or not (await study.policy(node)).chat):
        raise denied
    sources = {t.key: t for t in turns}
    required = {target.key}
    for key, parents in reversed(links.items()):
        if key in required:
            if not parents and not sources[key].answer.context.study_seqs:
                raise denied
            required.update(parents)
    blocked = set(limits.get("sources", ())) | {k[5:] for k in limits.get("items", ()) if k.startswith("turn:")}
    ids = {seq for key in required for seq in sources[key].answer.context.study_seqs}
    if not ids or blocked.intersection(required):
        raise denied
    rows = await study.store.chat_sources(node.region_id, node.id, ids)
    omitted = set(limits.get("omitStudy", ()))
    if (any(f.message_id in blocked for f in rows.values())
            or not all(_confirmed(sources[key], study, rows, sources, omitted) for key in required)):
        raise denied
    # 同一题可能在两张回执中出现。按实际证据编号去重，仅反馈本次涉及的考点。
    current = target.answer.context.study_seqs
    selected = {topic_key(rows[i]) for i in current}
    observations = _brief([row for row in rows.values() if not selected or topic_key(row) in selected])
    return Feedback(frozenset(links), frozenset(required), observations, _version(study, rows))


def _version(study, rows):
    return fingerprint_of({"receiver": study.receiver, "evidence": sorted(rows)})


def _brief(rows: list[StudyFact], cutoff: int = 0) -> tuple[LearningSignal, ...]:
    """同名考点也按来源分别对比，绝不把不同练习的作答合算成一次迁移。"""
    before = _signals([row for row in rows if row.seq <= cutoff]) if cutoff else {}
    signals = []
    for topic, (concept, label) in _signals(rows).items():
        added = [row for row in rows if row.seq > cutoff and topic_key(row) == topic] if cutoff else []
        note = ""
        if added:
            picks = {row.seq for row in added if row.kind == "practice.answered"}
            note = f"新增{len(picks)}次作答" if picks else "新增辅助记录"
            if topic in before and before[topic][1] != label:
                note += "，此前" + before[topic][1]
        signals.append(LearningSignal(concept, label, note))
    return tuple(signals)


async def feedback_for(node, turns: list[Turn], receiver: str, study: StudyContext | None, *, live=False) -> Feedback:
    """旧问答看原始回执。当前节点的本机预测另读已经提交的练习，绝不等待下一条聊天。"""
    base = await _receipt(node, turns, receiver, study)
    if not live or not study or not receiver.startswith("local:") or node.has_references:
        return base
    target = turns[-1]
    trace = target.answer.context
    audit = trace and trace.audit or {}
    limits = trace and trace.restrictions or {}
    if (limits.get("skipStudy") or audit.get("strategy") != STRATEGY or audit.get("status") != "completed"
            or audit.get("receiverKey") != study.receiver or audit.get("modelVersion") != study.version):
        return base
    policy = await study.policy(node)
    if not policy.chat:
        return base

    # 来源在本节点且属于当前讨论。排除和派生关系与普通聊天同样生效。
    restrictions = Restrictions(tuple(limits.get("sources", ())), tuple(limits.get("items", ())))
    choice = StudyChoice(omitted=tuple(limits.get("omitStudy", ())))
    visible, _ = permitted(turns, restrictions, choice, True, study.receiver)
    anchor = audit.get("taskAnchor") or target.key
    sources = {}
    for turn in visible:
        history = turn.answer.context
        if not history or history.knowledge_ids or history.reference_ids or history.merge_ids:
            continue
        if turn.key in base.linked and turn.key not in base.allowed:
            continue
        if f"turn:{turn.key}" in restrictions.items:
            continue
        if turn.key in (target.key, anchor) or (history.audit or {}).get("taskAnchor") == anchor:
            sources[turn.key] = turn.answer
    # 保存练习时已在同一个事务写入证据。有序日志是唯一事实来源，不另外积累计分或保存原题。
    rows = await study.store.recent(node.region_id, node_id=node.id, limit=240,
                                    kinds=("practice.answered", "practice.hint", "practice.revealed")) if policy.has_study else []
    revisions = {}
    active = {}
    for row in rows:
        if row.actor != "user" or row.seq in choice.omitted or row.message_id not in sources:
            continue
        if row.message_id not in revisions:
            revisions[row.message_id] = content_revision(sources[row.message_id].content)
        if row.source_revision == revisions[row.message_id]:
            active[row.seq] = row
    if not active:
        return base
    # 即使措辞没有变化，新增作答仍对应新的证据版本。
    signals = _brief(list(active.values()), trace.study_cutoff)
    return Feedback(base.linked, base.allowed, signals or base.observations, _version(study, active))
