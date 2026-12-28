"""追问、知识卡和模型上下文共用分叉上界，只在确实需要时取对话正文。"""

from domain.link import visible_sources
from domain.message import Message
from domain.node import Node
from domain.ports import MessageRepository, NodeRepository
from services.errors import InvalidReferenceError, NotFoundError

Segment = tuple[Node, list[Message]]


async def require_node(repo: NodeRepository, node_id: str, *, writing: bool = False) -> Node:
    node = await repo.get_by_id(node_id, for_update=writing)
    if node is None:
        raise NotFoundError("节点不存在，可能已被删除")
    return node


async def ancestry(repo: NodeRepository, target: Node | str) -> list[tuple[Node, frozenset[str] | None]]:
    node = await repo.get_by_id(target) if isinstance(target, str) else target
    if node is None:
        raise InvalidReferenceError("Node ancestry is incomplete")
    if not any(link.through for link in node.sources):
        return [(node, None)]
    nodes = {item.id: item for item in await repo.get_by_region(node.region_id)}
    try:
        return visible_sources(nodes, node.id)
    except ValueError as error:
        raise InvalidReferenceError(str(error)) from error


async def visible_ranges(repo: NodeRepository, messages: MessageRepository, target: Node | str):
    """每一条通过回答建立的关系都必须能核对。汇合时取同一上游最晚的合法界点。"""
    sources = await ancestry(repo, target)
    refs = {mid for _, anchors in sources if anchors for mid in anchors}
    found = await messages.answer_positions(refs) if refs else {}
    limits: dict[str, int | None] = {}
    for node, anchors in sources:
        if anchors is None:
            limits[node.id] = None
            continue
        if any(mid not in found or found[mid][0] != node.id for mid in anchors):
            raise InvalidReferenceError("Fork anchor is not visible")
        limits[node.id] = max(found[mid][1] for mid in anchors)
    return [node for node, _ in sources], limits


async def visible_segments(node_repo: NodeRepository, message_repo: MessageRepository,
                           target: Node | str, *, through: int | None = None) -> list[Segment]:
    path, limits = await visible_ranges(node_repo, message_repo, target)
    limits[path[-1].id] = through
    grouped = await message_repo.completed_in(limits)
    return [(node, grouped[node.id]) for node in path]
