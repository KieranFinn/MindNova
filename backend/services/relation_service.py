"""寻找联系：只读地看一遍整个区域，挑出值得放在一起看的节点。不调模型，不改任何东西。"""

import asyncio
import threading
from dataclasses import dataclass, field
from itertools import groupby

from domain.evidence import (
    MAX_FRAGMENT,
    TERMS_VERSION,
    Evidence,
    Fragment,
    Turn,
    completed_turns,
    content_revision,
    fragments_of,
    revision_of,
)
from domain.link import visible_sources
from domain.message import Message, OFFLINE_NOTE
from domain.node import Node
from domain.ports import MessageRepository, NodeRepository, RegionRepository, RelationRepository
from domain.relation_search import Pair, RelationIndex
from domain.semantic import EvidenceRef, signature
from services.errors import ConflictError, InvalidReferenceError, NotFoundError

FOCUS_LIMIT, REGION_LIMIT = 3, 20
Span = tuple[int, int, str]


@dataclass(frozen=True)
class Proposal:
    id: str
    from_id: str
    to_id: str
    rank_score: float
    words: list[str]
    reason: str
    from_evidence: list[Evidence]
    to_evidence: list[Evidence]
    kind: str = "candidate"
    method: str = TERMS_VERSION

    @property
    def refs(self) -> tuple[EvidenceRef, ...]:
        return tuple(EvidenceRef.of(proof) for proof in [*self.from_evidence, *self.to_evidence])


@dataclass(frozen=True)
class RelationPreview:
    revision: str
    eligible: int
    unconfirmed: int = 0
    unanswered: int = 0
    # 有完整问答的节点里，没得到完整回答、所以没参加的提问
    left_out_questions: int = 0
    # 和起点在同一条路上的，对话本来就连着，不再推荐
    connected: int = 0
    total: int = 0
    items: list[Proposal] = field(default_factory=list)


class RelationService:
    def __init__(
        self, region_repo: RegionRepository, node_repo: NodeRepository,
        message_repo: MessageRepository, relation_repo: RelationRepository | None = None,
    ):
        self.region_repo = region_repo
        self.node_repo = node_repo
        self.message_repo = message_repo
        self.relation_repo = relation_repo

    async def preview(
        self, region_id: str, focus_id: str | None = None, limit: int | None = None, stopped: threading.Event | None = None,
        *, other_id: str | None = None, from_message_id: str | None = None, to_message_id: str | None = None,
        offset: int = 0, from_span: Span | None = None, to_span: Span | None = None,
    ) -> RelationPreview:
        if await self.region_repo.get_by_id(region_id) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        nodes = {node.id: node for node in await self.node_repo.get_by_region(region_id)}
        if focus_id and focus_id not in nodes:
            if await self.node_repo.get_by_id(focus_id):
                raise InvalidReferenceError("这个节点不在当前区域里")
            raise NotFoundError("节点不存在，可能已被删除")
        messages = await self.message_repo.get_by_nodes([node.id for node in nodes.values() if not node.virtual])
        if other_id:
            if not focus_id or focus_id == other_id or other_id not in nodes:
                raise InvalidReferenceError("请选当前区域内两个不同的节点")
            return await asyncio.to_thread(
                _compare, nodes, messages, focus_id, other_id, from_message_id, to_message_id, stopped or threading.Event(),
                from_span, to_span,
            )
        if from_message_id or to_message_id:
            raise InvalidReferenceError("选择原话前，请先选定两个节点")
        hidden = await self.hidden_versions(region_id)
        # 大区域要算一会儿，放到旁边的线程里，不耽误正在出来的回答
        if hidden or offset:
            return await asyncio.to_thread(_search, nodes, messages, focus_id, limit, stopped or threading.Event(), hidden, offset)
        return await asyncio.to_thread(_search, nodes, messages, focus_id, limit, stopped or threading.Event())

    async def hidden_versions(self, region_id: str) -> dict[tuple[str, str], set[str]]:
        hidden: dict[tuple[str, str], set[str]] = {}
        if self.relation_repo:
            for item in await self.relation_repo.dismissals(region_id):
                hidden.setdefault((item.from_id, item.to_id), set()).add(item.evidence_revision)
            for edge in await self.relation_repo.get_by_region(region_id):
                if edge.status == "active":
                    ids = (min(edge.from_id, edge.to_id), max(edge.from_id, edge.to_id))
                    hidden.setdefault(ids, set()).add(signature(edge.refs))
        return hidden


def _search(
    nodes: dict[str, Node], messages: list[Message], focus_id: str | None, limit: int | None, stopped: threading.Event,
    hidden: dict[tuple[str, str], set[str]] | None = None, offset: int = 0,
) -> RelationPreview:
    spoken: dict[str, list[Turn]] = {}
    left_out = 0
    for node_id, own in groupby(sorted(messages, key=lambda item: item.node_id), key=lambda item: item.node_id):
        turns, missing = completed_turns(list(own))
        if turns:
            spoken[node_id] = turns
            left_out += missing
    together = _on_one_path(nodes)
    index = RelationIndex(
        {node_id: fragments_of(node_id, turns) for node_id, turns in spoken.items()},
        apart=lambda a, b: (a, b) not in together,
    )
    pairs = index.related(focus_id, stopped.is_set)
    unconfirmed = sum(node.virtual for node in nodes.values())
    contents = {message.id: message for message in messages}
    shown: list[Proposal] = []
    total = 0
    size = limit or (FOCUS_LIMIT if focus_id else REGION_LIMIT)
    for pair in pairs:
        if stopped.is_set():
            from domain.relation_search import Stopped
            raise Stopped
        versions = (hidden or {}).get((pair.left_id, pair.right_id))
        display = offset <= total < offset + size
        # 大区域里可能有成千上万对。只为将要显示或需要核对版本的那几对定位原句。
        if versions or display:
            proposed = _proposal(index, pair.seen_from(focus_id) if focus_id else pair, contents)
            if versions and signature(proposed.refs) in versions:
                continue
            if display:
                shown.append(proposed)
        total += 1
    return RelationPreview(
        revision=revision_of(nodes.values(), messages, TERMS_VERSION),
        eligible=len(spoken),
        unconfirmed=unconfirmed,
        unanswered=len(nodes) - unconfirmed - len(spoken),
        left_out_questions=left_out,
        connected=sum(focus_id in pair and all(item in spoken for item in pair) for pair in together) if focus_id else 0,
        total=total,
        items=shown,
    )


def _proposal(index: RelationIndex, pair: Pair, messages: dict[str, Message]) -> Proposal:
    words: list[str] = []
    left: list[Evidence] = []
    right: list[Evidence] = []
    for match in pair.matches:
        quotes = [_quote(messages, piece) for piece in (match.left, match.right)]
        shared, *spans = index.shared_words(match, *quotes)
        words += [word for word in shared if word not in words]
        for side, piece, quote, (start, end) in zip((left, right), (match.left, match.right), quotes, spans):
            message = messages[piece.message_id]
            side.append(Evidence(
                piece.node_id, message.id, message.seq, message.role,
                piece.start + start, piece.start + end, content_revision(message.content), quote,
            ))
    words = words[:3]
    reason = f"两边都说到{'、'.join(f'「{word}」' for word in words)}"
    return Proposal(f"{pair.left_id}:{pair.right_id}", pair.left_id, pair.right_id, round(pair.score, 6), words, reason, left, right)


def _quote(messages: dict[str, Message], piece: Fragment) -> str:
    return messages[piece.message_id].content[piece.start:piece.end]


def _on_one_path(nodes: dict[str, Node]) -> set[tuple[str, str]]:
    """哪些节点本来就连着，不用再推荐：一个能看到另一个的对话，或者一个是由另一个融合、延伸来的。"""
    result: set[tuple[str, str]] = set()
    for node_id, node in nodes.items():
        result.update(
            (min(node_id, link.source_id), max(node_id, link.source_id))
            for link in node.sources if link.kind in ("merge", "related")
        )
        try:
            above = visible_sources(nodes, node_id)[:-1]
        except ValueError:
            continue  # 来历不全的旧节点，当它是独立的
        result.update((min(node_id, item.id), max(node_id, item.id)) for item, _ in above)
    return result


def _compare(
    nodes: dict[str, Node], messages: list[Message], a: str, b: str,
    first: str | None, second: str | None, stopped: threading.Event,
    from_span: Span | None = None, to_span: Span | None = None,
) -> RelationPreview:
    """手动指定两端时也能比较已有的分支。没有词项命中就请人自己判断，不假装发现了关系。"""
    turns = {key: completed_turns([item for item in messages if item.node_id == key])[0] for key in (a, b)}
    if any(nodes[key].virtual or not turns[key] for key in (a, b)):
        raise InvalidReferenceError("请选择两个已经确认、聊过完整问答的节点")

    def quote(key: str, message_id: str | None, span: Span | None) -> list[Evidence]:
        eligible = [message for turn in turns[key] for message in (turn.question, turn.answer)]
        current = next((m for m in eligible if m.id == message_id), None) if message_id else turns[key][-1].question
        if not current or current.content.endswith(OFFLINE_NOTE):
            raise InvalidReferenceError("请选择这一端已经完成的提问或真实回答")
        content = current.content
        revision = content_revision(content)
        if span:
            start, end, shown = span
            if shown != revision:
                raise ConflictError("原消息已变化，请重新选择原话", "evidence_changed")
            if not (0 <= start < end <= len(content) and end - start <= MAX_FRAGMENT and content[start:end].strip()):
                raise InvalidReferenceError("原文范围无效，请选择 1 至 400 字的原话")
        else:
            start = len(content) - len(content.lstrip())
            end = min(len(content.rstrip()), start + MAX_FRAGMENT)
        return [Evidence(key, current.id, current.seq, current.role, start, end, revision, content[start:end])]

    item = None
    if not first and not second:
        index = RelationIndex({key: fragments_of(key, own) for key, own in turns.items()})
        pairs = index.related(a, stopped.is_set)
        if pairs:
            item = _proposal(index, pairs[0].seen_from(a), {message.id: message for message in messages})
    if not item:
        item = Proposal(f"{a}:{b}", a, b, 0, [], "手动选择的两段原话",
                        quote(a, first, from_span), quote(b, second, to_span), method="manual")
    return RelationPreview(revision_of(nodes.values(), messages, TERMS_VERSION), eligible=2, total=1, items=[item])
