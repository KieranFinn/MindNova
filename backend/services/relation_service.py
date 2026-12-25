"""寻找联系：只读地看一遍整个区域，挑出值得放在一起看的节点。不调模型，不改任何东西。"""

import asyncio
import hashlib
import threading
from dataclasses import dataclass, field
from itertools import groupby

from domain.evidence import TERMS_VERSION, Fragment, Turn, completed_turns, content_revision, fragments_of
from domain.link import visible_sources
from domain.message import Message
from domain.node import Node
from domain.ports import MessageRepository, NodeRepository, RegionRepository
from domain.relation_search import Pair, RelationIndex
from services.errors import InvalidReferenceError, NotFoundError

FOCUS_LIMIT, REGION_LIMIT = 3, 20


@dataclass(frozen=True)
class Evidence:
    """一句原话。start、end 是两边共有的词在消息里占的那一段，quote 是它所在的整句。"""

    node_id: str
    message_id: str
    seq: int
    role: str
    start: int
    end: int
    revision: str
    quote: str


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
    def __init__(self, region_repo: RegionRepository, node_repo: NodeRepository, message_repo: MessageRepository):
        self.region_repo = region_repo
        self.node_repo = node_repo
        self.message_repo = message_repo

    async def preview(
        self, region_id: str, focus_id: str | None = None, limit: int | None = None, stopped: threading.Event | None = None,
    ) -> RelationPreview:
        if await self.region_repo.get_by_id(region_id) is None:
            raise NotFoundError("区域不存在，可能已被删除")
        nodes = {node.id: node for node in await self.node_repo.get_by_region(region_id)}
        if focus_id and focus_id not in nodes:
            if await self.node_repo.get_by_id(focus_id):
                raise InvalidReferenceError("这个节点不在当前区域里")
            raise NotFoundError("节点不存在，可能已被删除")
        messages = await self.message_repo.get_by_nodes([node.id for node in nodes.values() if not node.virtual])
        # 大区域要算一会儿，放到旁边的线程里，不耽误正在出来的回答
        return await asyncio.to_thread(_search, nodes, messages, focus_id, limit, stopped or threading.Event())


def _search(
    nodes: dict[str, Node], messages: list[Message], focus_id: str | None, limit: int | None, stopped: threading.Event,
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
    shown = pairs[: limit or (FOCUS_LIMIT if focus_id else REGION_LIMIT)]
    return RelationPreview(
        revision=_revision(nodes, messages),
        eligible=len(spoken),
        unconfirmed=unconfirmed,
        unanswered=len(nodes) - unconfirmed - len(spoken),
        left_out_questions=left_out,
        connected=sum(focus_id in pair and all(item in spoken for item in pair) for pair in together) if focus_id else 0,
        total=len(pairs),
        items=[_proposal(index, pair.seen_from(focus_id) if focus_id else pair, contents) for pair in shown],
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
    """哪些节点的对话本来就连着：一个能看到另一个。"""
    result: set[tuple[str, str]] = set()
    for node_id in nodes:
        try:
            above = visible_sources(nodes, node_id)[:-1]
        except ValueError:
            continue  # 来历不全的旧节点，当它是独立的
        result.update((min(node_id, node.id), max(node_id, node.id)) for node, _ in above)
    return result


def _revision(nodes: dict[str, Node], messages: list[Message]) -> str:
    """标题、是否确认、每句话的内容都没变，编号就不变。拖动位置、切换选中不影响。"""
    digest = hashlib.sha256(TERMS_VERSION.encode())
    for node in sorted(nodes.values(), key=lambda item: item.id):
        digest.update(f"\n{node.id}|{node.title}|{node.virtual}".encode())
    for message in sorted(messages, key=lambda item: (item.node_id, item.seq, item.id)):
        digest.update(f"\n{message.id}|{message.status}|{content_revision(message.content)}".encode())
    return digest.hexdigest()[:16]
