"""节点存在性、结构修改与分叉上下文的可见范围。"""

from collections.abc import Iterable

from domain.link import visible_sources
from domain.message import Message
from domain.node import Node
from domain.ports import MessageRepository, NodeRepository
from services.errors import ConflictError, InvalidReferenceError, NotFoundError

Segment = tuple[Node, list[Message]]


async def require_node(repo: NodeRepository, node_id: str, *, writing: bool = False) -> Node:
    node = await repo.get_by_id(node_id, for_update=writing)
    if node is None:
        raise NotFoundError("节点不存在，可能已被删除")
    return node


async def require_leaves(
    repo: NodeRepository, *node_ids: str, region_nodes: Iterable[Node] | None = None, code: str = "node_has_children",
) -> None:
    """写入前在同一事务中检查真实归属。可复用完整区域快照，不能用视图过滤后的节点。"""
    if region_nodes is None:
        blocked = await repo.has_children(node_ids)
    else:
        targets = set(node_ids)
        blocked = any(node.parent_id in targets for node in region_nodes)
    if blocked:
        raise ConflictError("请先处理子节点，再操作当前节点。", code)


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
