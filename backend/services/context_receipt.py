"""按已经保存的发送记录，临时还原能核对的片段。不可见、已变化或未授权的材料不补读。"""
import json
import re
from dataclasses import dataclass

from domain.context_policy import STRATEGY, Turn, compact, pairs
from domain.evidence import content_revision
from domain.message import Message
from domain.operation import fingerprint_of
from services.context_manager import ContextManager
from services.context_native import _signature
from services.errors import ConflictError, NotFoundError
from services.study_context import study_line
from services.visibility import visible_segments

_MAX = 240
_MARKER = re.compile("〔(?:代码留在本机|网页留在本机|交互图示)〕")


@dataclass(frozen=True)
class Entry:
    kind: str
    title: str
    node_id: str
    quote: str
    shortened: bool
    message_id: str | None = None
    seq: int | None = None
    role: str | None = None
    revision: str | None = None
    start: int | None = None
    end: int | None = None


def _quote(title: str, message: Message, kind: str, start: int, end: int) -> Entry | None:
    """和提取原句时一样去掉两端空白。坐标按 Unicode 字符计，换行、表情都与原文一致。"""
    if not 0 <= start < end <= len(message.content):
        return None
    raw = message.content[start:end]
    text = raw.strip()
    if not text:
        return None
    start += len(raw) - len(raw.lstrip())
    return Entry(kind, title, message.node_id, text[:_MAX], len(text) > _MAX, message.id, message.seq,
                 message.role, content_revision(message.content), start, start + min(len(text), _MAX))


def _turn(title: str, turn: Turn, item: dict, task: str) -> list[Entry]:
    result = []
    if item["kind"] == "excerpt":
        # 摘录只还原命中的区间。不得把未送出的相邻原文一起补回来。
        messages = {m.seq: m for m in (turn.question, turn.answer)}
        for span in item.get("ranges", ()):
            if len(span) != 3 or not all(type(n) is int for n in span):
                continue
            seq, start, end = span
            message = messages.get(seq)
            if message and compact(message, False).content == message.content:
                if entry := _quote(title, message, "excerpt", start, end):
                    result.append(entry)
        return result
    for message in (turn.question, turn.answer):
        # 历史小票有时没有 compact 标志。仅逐字或代码任务可能完整发送代码。
        sent = compact(message, item.get("compact") is False and task in ("literal", "code")).content
        source = message.content
        fragment = sent if sent == source else next((s for s in _MARKER.split(sent) if s.strip() and s in source), "")
        start = source.find(fragment)
        if entry := _quote(title, message, "turn", start, start + len(fragment)):
            result.append(entry)
    return result


async def _study(manager, node, audit, trace, item):
    study = manager.study
    seq = item.get("evidenceSeq")
    if (not study or audit.get("receiverKey") != study.receiver or seq not in trace.study_seqs
            or not (await study.policy(node)).chat):
        return ""
    fact = await study.store.by_seq(node.region_id, seq)
    if (not fact or fact.actor != "user" or fact.node_id != node.id or fact.message_id != item["messageId"]
            or fact.source_revision != item["revision"]):
        return ""
    line = study_line(fact)
    if content_revision(line) != item.get("studyRevision"):
        return ""
    parts = json.loads(line)
    return parts.get("题干") or parts.get("实验") or ""


async def read_receipt(manager: ContextManager, node_id: str, answer_id: str) -> dict:
    """按原提问的上界和今天仍可见的分叉读取。既不重新选材，也不动用一次性参考卡授权。"""
    answer = await manager.message_repo.get_by_id(answer_id)
    if (not answer or answer.node_id != node_id or answer.role != "assistant"
            or answer.status != "completed" or not answer.request_id):
        raise NotFoundError("找不到这条完整回答。")
    trace = answer.context
    audit = (trace and trace.audit) or {}
    if audit.get("status") != "completed" or audit.get("strategy") != STRATEGY:
        raise ConflictError("这条旧回答没有可核对的发送记录。")
    questions = await manager.message_repo.get_by_request(node_id, answer.request_id, "user")
    if len(questions) != 1 or questions[0].seq >= answer.seq or questions[0].status != "completed":
        raise ConflictError("这条回答对应的提问已无法核对。")
    prompt = questions[0]
    if audit.get("promptRevision") and content_revision(prompt.content) != audit["promptRevision"]:
        raise ConflictError("提问已改变，不能还原当时的原文。")
    segments = await visible_segments(manager.node_repo, manager.message_repo, node_id, through=prompt.seq - 1)
    node = segments[-1][0]
    if audit.get("scope") != fingerprint_of({"path": _signature(segments)}):
        raise ConflictError("对话路径已变化，不能还原原来的引用范围。")
    names = {n.id: n.title for n, _ in segments}
    sources = {t.key: t for t in pairs(segments)}
    entries = [_quote(node.title, prompt, "question", 0, len(prompt.content))]
    unavailable = 0
    items = audit.get("items") or []
    openings = await manager._openings([n for n, _ in segments]) if trace.merge_ids else {}
    for item in items:
        kind, owner = item.get("kind"), item.get("nodeId")
        if kind == "reference":
            # 一次性手选卡只保留数量，不能因查看回执再次读取。
            continue
        if kind == "opening":
            text, merge = openings.get(owner, ("", None))
            if merge and merge == item.get("mergeId") and content_revision(text) == item.get("revision"):
                summary = text.partition("\n")[2].strip()
                entries.append(Entry(kind, names[owner], owner, summary[:_MAX], len(summary) > _MAX))
            else:
                unavailable += 1
            continue
        turn = sources.get(item.get("messageId"))
        if not turn or any(item.get(key) != value for key, value in turn.origin(kind).items()):
            unavailable += 1
            continue
        if kind in ("turn", "excerpt"):
            quotes = _turn(names[owner], turn, item, audit.get("task", ""))
            entries.extend(quotes)
            unavailable += int(not quotes)
            continue
        text = ""
        if kind == "study" and owner == node.id:
            text = await _study(manager, node, audit, trace, item)
        elif kind == "figure":
            # 只有当时参数的编号，不能以今天的画面冒充当时的参数。
            entries.append(Entry(kind, names[owner], owner, "", False, turn.key, turn.answer.seq))
            continue
        if text:
            entries.append(Entry(kind, names[owner], owner, text[:_MAX], len(text) > _MAX, turn.key, turn.answer.seq))
        else:
            unavailable += 1
    return {"entries": [e for e in entries if e], "unavailable": unavailable}
