"""仅沿当前节点读取。分叉只承认当时允许的直接来处，不递归装入父路径。"""
from dataclasses import asdict, replace

from domain.context_policy import Restrictions, STRATEGY, Turn, pairs, permitted, study_links
from domain.evidence import content_revision
from domain.message import Message, OFFLINE_NOTE
from domain.node import Node
from domain.node_basis import BasisStore, Origin, Snapshot, branch_key, scope_of, stamp, visible_body
from domain.ports import MessageRepository, NodeRepository
from services.errors import ConflictError
from services.node_feedback import Feedback, feedback_for
from services.study_context import StudyContext


def private(answer: Message, *, check_study=False) -> bool:
    trace = answer.context
    if not trace:
        return False
    return bool(trace.reference_ids or trace.knowledge_ids or trace.merge_ids
                or not check_study and (trace.study_seqs or (trace.audit or {}).get("studyLinked")))


def approved(turns: list[Turn], answer: Message) -> tuple[Turn, ...]:
    """原聊天未选或只获准节选的轮次不能进入节点摘要或补全。"""
    trace = answer.context
    audit = trace and trace.audit
    allowed = {item.get("messageId"): item for item in (audit or {}).get("items", []) if item.get("kind") == "turn"}
    omitted = trace and trace.restrictions or {}
    restrict = Restrictions(tuple(omitted.get("sources", ())), tuple(omitted.get("items", ())))
    turns, _ = permitted(turns, restrict, None, False, "")
    eligible = []
    for turn in turns:
        item = allowed.get(turn.key)
        if (not item or item.get("ranges") or private(turn.answer) or turn.answer.content.endswith(OFFLINE_NOTE)
                or f"turn:{turn.key}" in restrict.items):
            continue
        expected = turn.origin()
        if all(item.get(k) == expected[k] for k in ("nodeId", "questionId", "revision", "questionRevision")):
            eligible.append(turn)
    return tuple(eligible)


def _retained(turns: list[Turn], history: tuple[Turn, ...], answer: Message, receiver: str, access: Feedback) -> set[str]:
    """预算裁剪不丢失本机已经整理过的认识。只校验来源，不补发省略的原件。"""
    trace = answer.context
    audit = trace and trace.audit or {}
    if (receiver.startswith("local:") and audit.get("strategy") == STRATEGY
            and audit.get("task") not in ("new", "missing") and not trace.restrictions
            and not audit.get("omittedSources") and not audit.get("omittedItems")):
        anchor = audit.get("taskAnchor")
        return {stamp(t) for t in turns if (not anchor or anchor == t.key or
                t.answer.context and (t.answer.context.audit or {}).get("taskAnchor") == anchor)
                and (t.key in access.allowed or t.key not in access.linked and not private(t.answer))
                and not t.answer.content.endswith(OFFLINE_NOTE)}
    return {stamp(t) for t in history if t.key not in access.linked}


async def _fork(nodes, messages, node: Node, answer: Message, origin: Origin | None, receiver: str):
    # 首次手动分支可以在首轮补客观摘要。之后仅核对锚点，不取新对话。
    if not node.parent_id or not node.fork_message_id or node.legacy_unanchored:
        return None, ""
    if not any(link.source_id == node.parent_id and link.kind == "branch" and link.through == node.fork_message_id
               for link in node.sources):
        return None, ""
    parent = await nodes.get_by_id(node.parent_id)
    if not parent or parent.region_id != node.region_id or parent.virtual:
        return None, ""
    message = await messages.get_by_id(node.fork_message_id)
    if (not message or message.node_id != parent.id or message.status != "completed" or message.role != "assistant"
            or message.content.endswith(OFFLINE_NOTE) or private(message)):
        return None, ""
    revision = content_revision(message.content)
    if origin and (origin.node, origin.message, origin.revision) != (parent.id, message.id, revision):
        return None, ""
    material = await messages.completed_in({parent.id: message.seq})
    turns = pairs([(parent, material[parent.id])])
    if not turns or turns[-1].key != message.id or message.id in study_links(turns) or not approved([turns[-1]], answer):
        return None, ""
    if not origin:
        origin = Origin(parent.id, message.id, revision, proof=stamp(turns[-1]))
    elif origin.proof != branch_key(parent, message.id, revision, origin.excerpt):
        return None, ""
    elif origin.receiver != receiver:
        origin = replace(origin, background="")
    if origin.excerpt:
        return origin, origin.excerpt
    return origin, turns[-1].question.content + "\n" + visible_body(message)


async def snapshot(nodes: NodeRepository, messages: MessageRepository, store: BasisStore | None,
                   node: Node, answer: Message, receiver: str, study: StudyContext | None = None, *, live=False) -> Snapshot:
    if (private(answer, check_study=True) or answer.node_id != node.id or answer.status != "completed"
            or node.locked_by or node.virtual):
        raise ConflictError("此轮材料不可用于节点理解。")
    records = await messages.completed_in({node.id: answer.seq})
    turns = pairs([(node, records[node.id])])
    if not turns or turns[-1].key != answer.id or turns[-1].answer.content != answer.content:
        raise ConflictError("来源已变化，请重新选择。")
    access = await feedback_for(node, turns, receiver, study, live=live)
    current = turns.pop()
    return await _assemble(nodes, messages, store, node, receiver, turns, current, access)


async def reading_snapshot(nodes, messages, store, node, question, answer, receiver):
    """仅供本机预读。未完成的消息不能通过正式快照入口，也不能提交笔记或预测。"""
    trace = answer.context
    audit = trace and trace.audit or {}
    if (not receiver.startswith("local:") or not trace or private(answer) or trace.restrictions
            or trace.figure_id or audit.get("strategy") != STRATEGY or audit.get("omittedSources")
            or audit.get("omittedItems") or answer.status != "generating" or not answer.request_id
            or node.has_references or node.virtual or node.locked_by or node.merge_id):
        return None
    rows = await messages.get_by_request(node.id, answer.request_id)
    if (len(rows) != 2 or rows[0].id != question.id or rows[0].content != question.content
            or rows[0].status != "completed" or rows[1].id != answer.id or rows[1].status != "generating"):
        return None
    records = await messages.completed_in({node.id: question.seq - 1})
    turns = pairs([(node, records[node.id])])
    current = Turn(0, question, answer, len(turns))
    linked = study_links([*turns, current])
    if current.key in linked:
        return None
    return await _assemble(nodes, messages, store, node, receiver, turns, current, Feedback(frozenset(linked)))


async def _assemble(nodes, messages, store, node, receiver, turns, current, access):
    answer = current.answer
    # 练习只携带短反馈。前文正文始终执行原有的严格过滤。
    history = tuple(t for t in approved(turns, answer) if t.key not in access.linked)
    base, original = await store.read(node.id) if store else (None, None)
    if store and base and base.seq > answer.seq:
        base = await store.at(node.id, answer.seq)
    origin, quote = await _fork(nodes, messages, node, answer, original, receiver)
    if base:
        # 回到旧回答同样核验当前权限、原先的消息版本与可见时点。
        if (base.seq > answer.seq or base.scope != scope_of(node) or base.receiver != receiver
                or (base.seq == answer.seq and base.message != answer.id)
                or base.fork != (origin.proof if origin else "")
                or not set(base.references).issubset(_retained(turns, history, answer, receiver, access) | {stamp(current)})):
            base = None
    return Snapshot(node, current, receiver, history, base, origin, quote, access.observations,
                    bool(access.allowed or access.observations), access.revision)


async def developer_focus(messages: MessageRepository, node_id: str) -> Message | None:
    """调试时读取刚提交、正在等待回答的原问题。它不会预先改变已确认的合并计数。"""
    rows = await messages.get_by_node(node_id)
    if rows and rows[-1].role == "assistant" and rows[-1].status == "generating":
        if len(rows) > 1 and rows[-2].role == "user" and rows[-1].request_id == rows[-2].request_id:
            return rows[-2]
    return None


async def developer_view(nodes: NodeRepository, messages: MessageRepository, store: BasisStore, node_id: str):
    """本机调试调用，不注册为 HTTP 或开放接口。待答问题实时可见，不混入已经确认的五项。"""
    node = await nodes.get_by_id(node_id)
    if not node or node.virtual or node.locked_by or node.has_references:
        return None
    pending = await developer_focus(messages, node_id)
    base, _ = await store.read(node.id)
    selected = None
    answer = await messages.latest_completed_assistant(node_id)
    if base and answer and not private(answer):
        selected = await snapshot(nodes, messages, store, node, answer, base.receiver)
    current = selected and selected.prior
    return {
        "title":node.title, "pending":pending.content if pending else None,
        "basis":{**asdict(current), "summary":current.summary} if current else None,
        "origin":asdict(selected.origin) if selected and selected.origin else None,
    }
