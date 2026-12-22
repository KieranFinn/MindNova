import uuid
from datetime import datetime

import pytest

from domain.datetime_utils import utc_now

from domain.node_summary import NodeSummary
from infra.repositories import NodeSummaryRepository
from tests.conftest import create_region


@pytest.mark.asyncio
async def test_save_and_get_latest_summary(summary_repo: NodeSummaryRepository):
    """保存摘要后应能查询到最新摘要，同一 node 保存新摘要会覆盖旧摘要。"""
    region = await create_region(summary_repo.db)
    node_id = region.root_node_id

    old_summary = NodeSummary(
        id=str(uuid.uuid4()),
        node_id=node_id,
        content="旧摘要",
        message_count=5,
        created_at=utc_now(),
    )
    await summary_repo.save(old_summary)

    fetched = await summary_repo.get_latest_by_node(node_id)
    assert fetched is not None
    assert fetched.content == "旧摘要"
    assert fetched.message_count == 5

    new_summary = NodeSummary(
        id=str(uuid.uuid4()),
        node_id=node_id,
        content="新摘要",
        message_count=10,
        created_at=utc_now(),
    )
    await summary_repo.save(new_summary)

    fetched = await summary_repo.get_latest_by_node(node_id)
    assert fetched is not None
    assert fetched.content == "新摘要"
    assert fetched.message_count == 10


@pytest.mark.asyncio
async def test_get_latest_summary_returns_none_when_missing(
    summary_repo: NodeSummaryRepository,
):
    """没有摘要时应返回 None。"""
    region = await create_region(summary_repo.db)
    fetched = await summary_repo.get_latest_by_node(region.root_node_id)
    assert fetched is None


@pytest.mark.asyncio
async def test_delete_by_node(summary_repo: NodeSummaryRepository):
    """按 node_id 删除摘要。"""
    region = await create_region(summary_repo.db)
    node_id = region.root_node_id

    summary = NodeSummary(
        id=str(uuid.uuid4()),
        node_id=node_id,
        content="摘要",
        message_count=3,
        created_at=utc_now(),
    )
    await summary_repo.save(summary)
    assert await summary_repo.get_latest_by_node(node_id) is not None

    await summary_repo.delete_by_node(node_id)
    assert await summary_repo.get_latest_by_node(node_id) is None
