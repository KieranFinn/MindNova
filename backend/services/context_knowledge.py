"""相关正式卡的一跳查找。候选、未授权学习资料和失效关联不参与。"""
from domain.evidence import content_revision
from domain.knowledge_search import rank_knowledge
from domain.mkl import SCHEMA, RELATIONS, active_edges, from_card
from services.context_manager import KNOWLEDGE_LIMIT, KNOWLEDGE_MIN_SCORE
from services.errors import ConflictError

_MAX = KNOWLEDGE_LIMIT * 3


async def _active(store, path, cards, versions, messages):
    # 先按明确可见的编号集过滤，再核实两端的来源、正文版本及分叉上界。
    units = {}
    for card in cards:
        source = versions.get(card.id)
        if source and source.language == SCHEMA and source.revision:
            for unit in from_card(card, messages[card.source_message_id], source):
                units[unit.id] = unit
    if len(units) < 2:
        return []
    edges = await store.unit_edges(path[-1].region_id, [card.id for card in cards])
    return active_edges(edges, units, await store.limits(path)) if edges else []


async def related(manager, segments, limits, question, origins, familiar, represented):
    path = [n for n, _ in segments]
    messages = {t.key: t.answer for t in origins.values()}
    cards = [card for card in await manager.visible_cards(path[-1].id, manager.knowledge_repo, segments)
             if card.source_message_id in messages and card.node_id == messages[card.source_message_id].node_id
             and f"card:{card.id}" not in limits.items]
    if not cards:
        return []
    store = getattr(manager.knowledge_repo, "context_cards", None)
    versions = await store.unit_versions(cards) if store else {}
    valid = {}
    for card in cards:
        source = versions.get(card.id)
        if source and (source.language != SCHEMA or source.revision
                       and source.revision != content_revision(messages[card.source_message_id].content)):
            continue
        valid[card.id] = card
    ranked = [m for m in rank_knowledge(valid.values(), question[:1024], _MAX) if m.score >= KNOWLEDGE_MIN_SCORE]
    if not ranked:
        return []
    def novelty(match):
        known = any(mid == match.card.source_message_id and topic in match.card.content.casefold()
                    and topic not in question.casefold() for mid, topic in familiar)
        return match.score * (.7 if known else 1)
    ranked.sort(key=novelty, reverse=True)
    active = await _active(store, path, list(valid.values()), versions, messages) if store else []
    emitted = set()
    result = []
    for match in ranked:
        card = match.card
        source = versions.get(card.id)
        changed = source and source.origin in ("edit", "restore")
        if card.id not in emitted and (card.source_message_id not in represented or changed):
            emitted.add(card.id)
            result.append((card, "已修订" if changed else "", {}))
        for edge in active:
            if card.id not in (edge.source_card, edge.target_card):
                continue
            peer = valid[edge.target_card if edge.source_card == card.id else edge.source_card]
            if peer.id in emitted or (peer.source_message_id in represented and peer.content in messages[peer.source_message_id].content):
                continue
            emitted.add(peer.id)
            result.append((peer, "关联卡 · " + RELATIONS[edge.relation],
                           {"relationSeq": edge.seq, "peerId": card.id, "peerVersion": card.version,
                            "peerMessageId": card.source_message_id}))
        if len(result) >= _MAX:
            break
    return result[:_MAX]


async def verify_related(manager, segments, items):
    linked = [entry for entry in items if entry.get("relationSeq")]
    if not linked:
        return
    store = getattr(manager.knowledge_repo, "context_cards", None)
    wanted = {e["peerId"]: e["peerVersion"] for e in linked} | {e["cardId"]: e["cardVersion"] for e in linked}
    path = [n for n, _ in segments]
    visible = await manager.visible_cards(path[-1].id, manager.knowledge_repo, segments)
    cards = [c for c in visible if wanted.get(c.id) == c.version]
    if store and len(cards) == len(wanted):
        messages = {m.id: m for _, group in segments for m in group}
        edges = await _active(store, path, cards, await store.unit_versions(cards), messages)
        if {entry["relationSeq"] for entry in linked}.issubset({edge.seq for edge in edges}):
            return
    raise ConflictError("关联知识已变化或撤回，请重新核对后发送。")
