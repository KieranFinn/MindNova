import pytest

from domain.events import RegionCreated
from infra.event_bus import InMemoryEventBus
from infra.repositories import MessageRepository
from services.region_service import RegionService


@pytest.mark.asyncio
async def test_create_region_and_root_node(region_service: RegionService):
    """创建 Region 时应自动创建同名 root Node。"""
    region = await region_service.create_region("机器学习", "学习机器学习基础")

    assert region.name == "机器学习"
    assert region.description == "学习机器学习基础"

    nodes = await region_service.list_nodes_by_region(region.id)
    assert len(nodes) == 1
    assert nodes[0].title == "机器学习"
    assert nodes[0].parent_id is None
    assert nodes[0].depth == 0


@pytest.mark.asyncio
async def test_create_region_publishes_event(
    region_service: RegionService,
    event_bus: InMemoryEventBus,
):
    """创建 Region 时应发布 RegionCreated 事件。"""
    events = []

    async def capture(event):
        events.append(event)

    event_bus.subscribe("RegionCreated", capture)

    region = await region_service.create_region("历史")

    assert len(events) == 1
    assert isinstance(events[0], RegionCreated)
    assert events[0].region_id == region.id
    assert events[0].root_node_id == region.root_node_id


@pytest.mark.asyncio
async def test_list_regions_sorted_by_created_at(
    region_service: RegionService,
):
    """list_regions 应按创建时间升序返回。"""
    r1 = await region_service.create_region("A")
    r2 = await region_service.create_region("B")

    regions = await region_service.list_regions()
    assert [r.name for r in regions] == ["A", "B"]
    assert regions[0].id == r1.id
    assert regions[1].id == r2.id


@pytest.mark.asyncio
async def test_get_region(region_service: RegionService):
    """get_region 应根据 ID 返回 Region 或 None。"""
    region = await region_service.create_region("测试")

    found = await region_service.get_region(region.id)
    assert found is not None
    assert found.id == region.id

    not_found = await region_service.get_region("non-existent-id")
    assert not_found is None


@pytest.mark.asyncio
async def test_update_region_name_and_description(
    region_service: RegionService,
):
    """update_region 应能分别更新名称和描述。"""
    region = await region_service.create_region("旧名称", "旧描述")

    updated = await region_service.update_region(
        region.id, name="新名称", description="新描述"
    )
    assert updated.name == "新名称"
    assert updated.description == "新描述"

    # 单独更新名称
    updated2 = await region_service.update_region(region.id, name="再次更新")
    assert updated2.name == "再次更新"
    assert updated2.description == "新描述"


@pytest.mark.asyncio
async def test_update_region_invalid_name(
    region_service: RegionService,
):
    """update_region 对非法名称应抛出 ValueError。"""
    region = await region_service.create_region("合法")

    with pytest.raises(ValueError):
        await region_service.update_region(region.id, name="")

    with pytest.raises(ValueError):
        await region_service.update_region(region.id, name="a" * 21)


@pytest.mark.asyncio
async def test_delete_region_cascades(
    region_service: RegionService,
    node_service,
    message_repo: MessageRepository,
):
    """删除 Region 应级联删除其下 Node 和 Message。"""
    region = await region_service.create_region("待删除")
    nodes = await region_service.list_nodes_by_region(region.id)
    root_node = nodes[0]

    # 创建子节点并添加消息
    child = await node_service.create_child_node(root_node.id, "子节点")
    from domain.message import Message
    from domain.datetime_utils import utc_now
    import uuid

    msg = Message(
        id=str(uuid.uuid4()),
        node_id=child.id,
        role="user",
        content="hello",
        created_at=utc_now(),
    )
    await message_repo.save(msg)

    await region_service.delete_region(region.id)

    assert await region_service.get_region(region.id) is None
    assert await node_service.get_node(root_node.id) is None
    assert await node_service.get_node(child.id) is None
    assert await message_repo.get_by_node(child.id) == []
