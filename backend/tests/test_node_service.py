import uuid

import pytest

from domain.datetime_utils import utc_now
from domain.message import Message
from domain.node import Node
from domain.node_summary import NodeSummary
from infra.repositories import (
    MessageRepository,
    NodeRepository,
    NodeSummaryRepository,
    RegionRepository,
)
from services.errors import ConflictError
from services.node_service import NodeService
from services.region_service import RegionService


@pytest.mark.asyncio
async def test_branch_endpoint_requires_a_parent(
    region_service: RegionService,
    node_service: NodeService,
):
    """分支接口仍要求来源，同级起点走单独的接口。"""
    region = await region_service.create_region("测试区")

    with pytest.raises(ConflictError, match="根节点"):
        await node_service.create_node(region.id, "第二个根")

    nodes = await region_service.list_nodes_by_region(region.id)
    assert [node.id for node in nodes] == [region.root_node_id]
    assert nodes[0].parent_id is None and nodes[0].depth == 0


@pytest.mark.asyncio
async def test_abstraction_rolls_back_all_changes_on_failure(region_service, node_service, monkeypatch):
    from domain.abstraction import Abstraction, Suggestion

    region = await region_service.create_region("主题")
    await node_service.add_root(region.id, "另一个起点")
    before = await region_service.list_nodes_by_region(region.id)

    async def fail():
        raise RuntimeError("模拟写入失败")

    monkeypatch.setattr(node_service.unit_of_work, "commit", fail)
    with pytest.raises(RuntimeError, match="模拟写入失败"):
        await node_service.apply_abstraction(region.id, before, Abstraction("上层", "联系", [Suggestion("候选", "候选什么？")]))
    assert (await region_service.get_region(region.id)).root_node_id == region.root_node_id
    assert await region_service.list_nodes_by_region(region.id) == before


@pytest.mark.asyncio
async def test_create_child_node(
    region_service: RegionService,
    node_service: NodeService,
):
    """在 Node 下创建子节点应正确设置 depth 和 parent。"""
    region = await region_service.create_region("测试区")
    root = (await region_service.list_nodes_by_region(region.id))[0]

    child = await node_service.create_child_node(root.id, "子节点")
    assert child.parent_id == root.id
    assert child.depth == 1

    grandchild = await node_service.create_child_node(child.id, "孙节点")
    assert grandchild.parent_id == child.id
    assert grandchild.depth == 2


@pytest.mark.asyncio
async def test_create_child_node_wrong_region(
    node_service: NodeService,
    region_service: RegionService,
):
    """子节点必须属于与父节点相同的 Region。"""
    r1 = await region_service.create_region("区1")
    r2 = await region_service.create_region("区2")
    root1 = (await region_service.list_nodes_by_region(r1.id))[0]

    with pytest.raises(ValueError, match="不属于"):
        await node_service.create_node(r2.id, "跨区节点", parent_id=root1.id)


@pytest.mark.asyncio
async def test_create_node_parent_not_found(
    node_service: NodeService,
    region_service: RegionService,
):
    """指定不存在的 parent_id 应报错。"""
    region = await region_service.create_region("测试区")

    with pytest.raises(ValueError, match="父节点不存在"):
        await node_service.create_node(region.id, "子节点", parent_id="no-such-id")


@pytest.mark.asyncio
async def test_update_node(
    node_service: NodeService,
    region_service: RegionService,
):
    """update_node 应更新节点标题。"""
    region = await region_service.create_region("测试区")
    node = (await region_service.list_nodes_by_region(region.id))[0]

    updated = await node_service.update_node(node.id, "新标题")
    assert updated.title == "新标题"

    found = await node_service.get_node(node.id)
    assert found is not None
    assert found.title == "新标题"


@pytest.mark.asyncio
async def test_update_node_not_found(node_service: NodeService):
    """更新不存在的节点应报错。"""
    with pytest.raises(ValueError, match="节点不存在"):
        await node_service.update_node("no-such-id", "标题")


@pytest.mark.asyncio
async def test_delete_node_bottom_up_only(
    node_service: NodeService,
    region_service: RegionService,
    message_repo: MessageRepository,
    summary_repo: NodeSummaryRepository,
):
    """有子节点时不动任何数据，自底向上删除时只清理对应节点的消息和摘要。"""
    region = await region_service.create_region("测试区")
    root = (await region_service.list_nodes_by_region(region.id))[0]
    child = await node_service.create_child_node(root.id, "子节点")
    grandchild = await node_service.create_child_node(child.id, "孙节点")

    # 给孙节点添加消息和摘要
    msg = Message(
        id=str(uuid.uuid4()),
        node_id=grandchild.id,
        role="user",
        content="hello",
        created_at=utc_now(),
    )
    await message_repo.save(msg)

    summary = NodeSummary(
        id=str(uuid.uuid4()),
        node_id=grandchild.id,
        content="摘要",
        message_count=1,
        created_at=utc_now(),
    )
    await summary_repo.save(summary)

    await node_service.unit_of_work.commit()
    before = await region_service.list_nodes_by_region(region.id)
    with pytest.raises(ConflictError, match="先处理子节点"):
        await node_service.delete_node(child.id)
    assert await region_service.list_nodes_by_region(region.id) == before
    assert (await message_repo.get_by_node(grandchild.id))[0].id == msg.id
    assert (await summary_repo.list_by_node(grandchild.id))[0].id == summary.id
    await node_service.delete_node(grandchild.id)
    await node_service.delete_node(child.id)

    assert await node_service.get_node(child.id) is None
    assert await node_service.get_node(grandchild.id) is None
    assert await message_repo.get_by_node(grandchild.id) == []
    assert await summary_repo.list_by_node(grandchild.id) == []

    # root 节点应保留
    assert await node_service.get_node(root.id) is not None


@pytest.mark.asyncio
async def test_delete_root_node_updates_region_root(
    node_service: NodeService,
    region_service: RegionService,
    region_repo: RegionRepository,
    node_repo: NodeRepository,
):
    """V1 迁移来的区域可能有多个根；删掉声明的那个时，应改指向剩下的根。"""
    region = await region_service.create_region("测试区")
    old_root = (await region_service.list_nodes_by_region(region.id))[0]
    legacy_root = Node.create_root(str(uuid.uuid4()), region.id, "旧数据里的另一个根")
    await node_repo.save(legacy_root)

    await node_service.delete_node(old_root.id)

    updated_region = await region_repo.get_by_id(region.id)
    assert updated_region is not None
    assert updated_region.root_node_id == legacy_root.id


@pytest.mark.asyncio
async def test_new_titles_are_short_but_long_legacy_titles_still_open(
    node_service: NodeService,
    region_service: RegionService,
    node_repo: NodeRepository,
):
    """新标题限 20 字；V1 允许到 100 字，旧标题必须照样读得出来。"""
    region = await region_service.create_region("测试区")
    with pytest.raises(ValueError, match="最多 20 个字"):
        await node_service.create_child_node(region.root_node_id, "长" * 21)

    legacy = Node(str(uuid.uuid4()), region.id, region.root_node_id, "旧" * 60, 1, utc_now(), legacy_unanchored=True)
    await node_repo.save(legacy)
    opened = await node_service.get_node(legacy.id)
    assert opened is not None and opened.title == "旧" * 60
    with pytest.raises(ValueError, match="最多 20 个字"):
        await node_service.update_node(legacy.id, "旧" * 21)
