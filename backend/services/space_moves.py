"""一次工作区手势只提交一次。两种视图及撤销共用同一套检查，不复制对话。"""

from dataclasses import dataclass

from domain.analysis import LayoutPosition
from domain.capsule import CAPSULES
from domain.history import positions_data
from domain.node import Node, Placement
from domain.ports import NodeRepository
from services.errors import ConflictError, NotFoundError
from services.node_service import NodeService
from services.visibility import require_leaves


@dataclass(frozen=True)
class SpaceState:
    placement: Placement
    parent: str | None
    point: tuple[float, float] | None


def _chain(nodes: dict[str, Node], node: Node) -> list[Node]:
    path, seen = [], set()
    while True:
        if node.id in seen:
            raise ConflictError("这条路径会形成循环，已保留原位置")
        seen.add(node.id)
        path.append(node)
        if not node.parent_id:
            return path
        if node.parent_id not in nodes:
            raise ConflictError("上层节点已经改变，请重新打开这个区域")
        node = nodes[node.parent_id]


async def _parent_change(
    repo: NodeRepository, nodes: dict[str, Node], child: Node, parent: Node | None, entry: str, restore_entry: bool,
) -> tuple[str, int]:
    """只调整没有上下文权限的归属线。分叉、延伸、融合来源不可借移动改写。"""
    if child.parent_id and not any(
        link.source_id == child.parent_id and link.kind == "lift" and not link.through
        for link in child.sources
    ):
        raise ConflictError("这条分支保留了来源回答，可以暂存到自由区，不能直接改换上层")
    if child.virtual or child.fork_message_id or child.legacy_unanchored or child.merge_id:
        raise ConflictError("待确认方向、原回答分支和融合结果请保留原有来源")
    if parent is None:
        # 允许把自由区内的归属叶节点独立出来，避免要求先移动有子节点的上层。
        return (child.id if restore_entry else entry), 0
    if parent.virtual or parent.locked_by or restore_entry:
        raise ConflictError("请先确认上层方向或完成融合")
    if any(link.source_id == parent.id for link in child.sources):
        raise ConflictError("已有一条来源线，不能把它改成归属线")
    path = _chain(nodes, parent)
    if any(n.id == child.id for n in path):
        raise ConflictError("不能把上层放进它自己的分支里")
    # 叶节点自身或原上层还在自由区时，只允许撤销独立，不开放任意跨区改挂。
    if any(n.placement == "independent" for n in path + _chain(nodes, child)):
        if child.parent_id is not None or not await repo.detached_from(child, parent.id):
            raise ConflictError("请先移回星图，再调整层级")
    return (path[-1].id if entry == child.id else entry), parent.depth + 1


async def move_in_region(
    service: NodeService,
    region_id: str,
    node_id: str,
    adoption: int | None,
    before: SpaceState,
    after: SpaceState,
    *,
    expected_entry: str | None = None,
    restore_entry: bool = False,
) -> str:
    """旧窗口、重放的撤销、迟到的网络响应都不能覆盖后来的编辑。"""
    region = await service.region_repo.get_by_id(region_id, for_update=True)
    if region is None or region_id == CAPSULES:
        raise NotFoundError("这个研究区域已不存在")
    node = await service.node_repo.get_by_id(node_id)
    if not node or node.region_id != region_id:
        raise NotFoundError("这个节点已经移走")
    entry = region.root_node_id
    points = await service.layout_repo.list_by_region(region_id)
    point = next(((p.x, p.y) for p in points if p.node_id == node_id), None)
    if node.adoption_version != adoption or SpaceState(node.placement, node.parent_id, point) != before:
        raise ConflictError("这个节点的位置或归属已经改变，已保留最新状态")
    if before == after:
        return entry
    placed = before.placement != after.placement
    moved = before.point != after.point
    reparent = before.parent != after.parent
    if node.virtual and (placed or reparent):
        raise ConflictError("请先确认待探索方向的关联，再单独移动")
    if placed and reparent:
        raise ConflictError("请先从自由区移出，再调整归属")
    if reparent or placed:
        nodes = {item.id: item for item in await service.node_repo.get_by_region(region_id)}
        await require_leaves(service.node_repo, node.id, region_nodes=nodes.values())
        if placed and any(n.placement == "independent" for n in _chain(nodes, node)[1:]):
            raise ConflictError("这个节点跟随上层暂存，不能单独移出自由区")
    position = {"point": {"x": after.point[0], "y": after.point[1]} if after.point else None} if moved else {}
    try:
        if reparent:
            if expected_entry != entry:
                raise ConflictError("区域的起点已经改变，请重试")
            parent = nodes.get(after.parent) if after.parent else None
            if after.parent and not parent:
                raise NotFoundError("找不到同一区域里的目标节点")
            next_entry, depth = await _parent_change(service.node_repo, nodes, node, parent, entry, restore_entry)
            if node.locked_by or await service.merge_repo.busy([node.id]):
                raise ConflictError("这条思路正在参与融合，请先消解")
            if await service.generation_repo.any_active([node.id, parent.id] if parent else [node.id]):
                raise ConflictError("相关节点正在回答，请稍后再调整层级")
            await service.history.record(
                region_id, "reparent", node.id, before=node.parent_id, parent=after.parent,
                rootNodeId=next_entry, **position,
            )
            if next_entry != entry and not await service.region_repo.replace_root(region_id, entry, next_entry):
                raise ConflictError("区域的起点已发生变化")
            await service.node_repo.reparent(node, after.parent, depth)
            await service.report_repo.mark_region_stale(region_id)
            entry = next_entry
        elif placed or after.point is None:
            await service.history.record(region_id, "placement", node.id, to=after.placement, **position)
            if placed:
                await service.node_repo.place(node, after.placement)
        else:
            await service.history.record(region_id, "move", **positions_data({node.id: after.point}))
        if moved:
            if after.point is None:
                await service.layout_repo.delete_by_nodes([node.id])
            else:
                await service.layout_repo.upsert_many([LayoutPosition(region_id, node.id, *after.point)])
        await service.unit_of_work.commit()
    except Exception:
        await service.unit_of_work.rollback()
        raise
    return entry
