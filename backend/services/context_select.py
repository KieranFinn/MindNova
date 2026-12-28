"""在剩余输入预算内分配整轮、知识卡和逐字摘录。原文与派生材料单独处理。"""
from dataclasses import dataclass, field

from domain.context_excerpt import LocalIndex, excerpts
from domain.context_policy import Restrictions, Turn, compact, priority, terms
from services.context_knowledge import related
from domain.message import Message
from services import prompts
from services.context_manager import ContextManager, Segment, KNOWLEDGE_SHARE, KNOWLEDGE_LIMIT


@dataclass
class Allocation:
    recent: list[list[Message]]
    notes: list[str | None]
    left: list[int]
    quoted: list[int]
    items: list[dict] = field(default_factory=list)
    knowledge: str | None = None
    ids: tuple[str, ...] = ()
    versions: tuple[int, ...] = ()
    missing: int = 0


def latest_eligible(turns: list[Turn], limits: Restrictions, task: str, focus: set[str]):
    """精确重复保留最新一轮。否定、改口、单位等只要原文不同就不会被合并。"""
    selected = []
    seen = set()
    disabled = set(limits.items)
    for turn in reversed(turns):
        if f"turn:{turn.key}" in disabled:
            continue
        key = turn.question.content, turn.answer.content
        if key in seen and task not in ("history", "literal") and turn.key not in focus:
            continue
        selected.append(turn)
        seen.add(key)
    return list(reversed(selected))


async def _knowledge(manager: ContextManager, allocation: Allocation, segments: list[Segment],
                     limits: Restrictions, question: str, available: int, candidates: list[Turn], familiar: tuple):
    if not candidates or not manager.knowledge_repo or not question or available < 12:
        return 0
    origins = {turn.key: turn for turn in candidates}
    available = min(available, int(manager.config.max_context_tokens * KNOWLEDGE_SHARE))
    represented = {item["messageId"] for item in allocation.items}
    matches = await related(manager, segments, limits, question, origins, familiar, represented)
    picked = []
    seen = set()
    cost = 0
    rendered = []
    for card, role, evidence in matches:
        content = card.content.strip()
        if not content or content in seen:
            continue
        line = f"〔{role}〕{content}" if role else content
        text = prompts.knowledge_block([*rendered, line])
        value = manager.cost_text("system", text)
        if value <= available:
            allocation.knowledge, cost = text, value
            picked.append(card)
            rendered.append(line)
            seen.add(content)
            allocation.items.append({**origins[card.source_message_id].origin("card"), **evidence,
                                     "cardId": card.id, "cardVersion": card.version})
            if len(picked) == KNOWLEDGE_LIMIT:
                break
    allocation.ids = tuple(c.id for c in picked)
    allocation.versions = tuple(c.version for c in picked)
    return cost


async def allocate(manager: ContextManager, segments: list[Segment], turns: list[Turn], task: str,
                   focus: set[str], limits: Restrictions, question: str, available: int, local: LocalIndex,
                   familiar: tuple) -> tuple[Allocation, int]:
    n = len(segments)
    target = Allocation([[] for _ in segments], [None] * n, [0] * n, [0] * n)
    rows = latest_eligible(turns, limits, task, focus)
    words = terms(question)
    latest = rows[-1].order if rows else -1
    bodies = {}
    sizes = {}
    for turn in rows:
        keep = task in ("literal", "code") and (turn.key in focus or not focus and turn.order == latest)
        bodies[turn.key] = compact(turn.question, keep), compact(turn.answer, keep)
        sizes[turn.key] = sum(manager.cost(m) for m in bodies[turn.key])
    total = sum(sizes.values())
    candidates = sorted(rows, key=lambda t: priority(t, words, focus, latest, task == "history"), reverse=True)
    # 显式要求的原件不能用片段冒充。如果原件放不下，预览和发送一起说明缺口。
    if candidates and task in ("literal", "code"):
        target.missing = max(0, sizes[candidates[0].key] - available)
        if target.missing:
            return target, available
    # 容量足够时不因消息数折叠。真正溢出时，优先保住当前可续接的一整轮。
    keep = set()
    reserve = min(available // 4, 1400) if total > available else 0
    for turn in candidates:
        size = sizes[turn.key]
        needs_exact = task in ("literal", "code") and not keep
        if size <= available - (0 if needs_exact or not keep and turn.order == latest else reserve):
            keep.add(turn.key)
            available -= size
    for turn in rows:
        if turn.key in keep:
            body = bodies[turn.key]
            target.recent[turn.sector].extend(body)
            origin = turn.origin()
            if body != (turn.question, turn.answer):
                origin["compact"] = True
            target.items.append(origin)
    # 原文或原句已使用时，避免同源的知识卡再占一遍。
    left = [t for t in candidates if t.key not in keep]
    # 为相关卡保留上限。原句中的更正与前提优先于泛化卡片。
    for i in reversed(range(n)):
        relevant = [t for t in left if t.sector == i]
        if not relevant:
            continue
        target.left[i] = len(relevant) * 2
        result = excerpts(relevant, available, words, local, manager.cost_text, task == "history")
        if result.note:
            target.notes[i] = result.note
            target.items.extend(result.origins)
            target.quoted[i] = sum(len(item["ranges"]) for item in result.origins)
            available -= manager.cost_text("system", result.note)
    available -= await _knowledge(manager, target, segments, limits, question, available, turns, familiar)
    represented = {item["messageId"] for item in target.items}
    if available and left:
        # 先前为资料预留的空间没用完，能放回整轮时归还给原文。
        for turn in left:
            if turn.key not in represented and sizes[turn.key] <= available:
                target.items.append(turn.origin())
                target.recent[turn.sector].extend(bodies[turn.key])
                target.left[turn.sector] -= 2
                available -= sizes[turn.key]
        for messages in target.recent:
            messages.sort(key=lambda m: m.seq)
    return target, available
