"""展开时只读本节点的整理结果。原文直接取本轮聊天计划，不从完整历史另造一份。"""
from domain.context_policy import pairs
from domain.evidence import content_revision
from domain.node_basis import BasisStore, branch_key
from services.context_manager import ContextManager
from services.context_native import LocalPlan
from services.errors import ConflictError
from services.inference_timing import visible_runs
from services.node_context import private, snapshot


def _materials(plan: LocalPlan):
    for i, ((node, _), messages) in enumerate(zip(plan.segments, plan.recent)):
        opening = plan.openings.get(node.id, ("", ""))[0]
        excerpt = plan.notes[i] if plan.notes else ""
        if messages or opening or excerpt:
            turns = [{"seq": t.answer.seq, "message_id": t.key, "question": t.question.content,
                      "answer": t.answer.content} for t in pairs([(node, messages)])]
            yield {"node_id": node.id, "title": node.title, "opening": opening, "excerpt": excerpt or "", "turns": turns}


def _fork(plan, origin):
    """未提问的新分支也能显示当时冻结的选区。只认计划里保留的直接锚点。"""
    node = plan.segments[-1][0]
    if not node.parent_id or not node.fork_message_id or node.legacy_unanchored:
        return None
    for (parent, _), kept in zip(plan.segments, plan.recent):
        if parent.id != node.parent_id or parent.region_id != node.region_id:
            continue
        anchor = next((m for m in kept if m.id == node.fork_message_id and m.role == "assistant"), None)
        if not anchor:
            return None
        result = dict(node_id=parent.id, message_id=anchor.id, title=parent.title, seq=anchor.seq,
                      selection="", background="")
        if (origin and not private(anchor) and origin.node == parent.id and origin.message == anchor.id
                and origin.revision == content_revision(anchor.content)
                and origin.proof == branch_key(parent, anchor.id, origin.revision, origin.excerpt)):
            result.update(selection=origin.excerpt, background=origin.background)
        return result
    return None


async def node_preview(contexts: ContextManager, plan: LocalPlan, store: BasisStore | None) -> dict:
    node, history = plan.segments[-1]
    result = {"title": node.title, "segments": list(_materials(plan))}
    result["runs"] = visible_runs(node.id, {m.id: m.seq for m in plan.recent[-1]})
    if not store or node.virtual or node.locked_by or node.has_references or plan.missing:
        return result
    base, origin = await store.read(node.id)
    result["fork"] = fork = _fork(plan, origin)
    answer = next((m for m in reversed(history) if m.role == "assistant" and m.status == "completed"), None)
    if not answer or not any(m.id == answer.id for m in plan.recent[-1]):
        return result
    # 复用整理时点、原文版本及学习授权核验。不把本机笔记、内部标识或模型判断装入聊天请求。
    receiver = base.receiver if base else "local:preview"
    try:
        current = await snapshot(contexts.node_repo, contexts.message_repo, store, node, answer, receiver,
                                 contexts.study, live=True)
    except ConflictError:
        return result
    if current.prior:
        progress = current.prior
        if fork and current.origin:
            fork["background"] = current.background
        result["progress"] = {
            "seq": progress.seq, "initial": progress.initial, "question": progress.question,
            "answer": progress.answer, **progress.overview.parts(),
            "topics": [{"text": t.text, "merges": t.merges} for t in progress.topics],
        }
    result["feedback"] = [dict(concept=f.concept, observation=f.observation, change=f.change) for f in current.feedback]
    return result
