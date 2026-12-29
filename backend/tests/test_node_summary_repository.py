import uuid

import pytest

from domain.datetime_utils import naive_utc, utc_now
from domain.node_summary import NodeSummary
from infra.repositories import NodeSummaryRepository
from tests.conftest import create_region


@pytest.mark.asyncio
async def test_saving_at_the_same_position_replaces_only_that_summary(summary_repo: NodeSummaryRepository):
    """同一位置只留一份摘要，其他分叉独立保留。"""
    region = await create_region(summary_repo.db)
    node_id = region.root_node_id

    def summary(text: str, through: int):
        return NodeSummary(str(uuid.uuid4()), node_id, text, through, naive_utc(utc_now()), through_seq=through)

    prior = summary("旧摘要", 5)
    later = summary("另一分叉", 10)
    revised = summary("新摘要", 5)
    await summary_repo.save(prior)
    await summary_repo.save(later)
    await summary_repo.save(revised)
    assert await summary_repo.list_by_node(node_id) == [revised, later]


@pytest.mark.asyncio
async def test_list_returns_empty_when_missing(
    summary_repo: NodeSummaryRepository,
):
    """没有摘要时应返回空列表。"""
    region = await create_region(summary_repo.db)
    assert await summary_repo.list_by_node(region.root_node_id) == []


@pytest.mark.asyncio
async def test_delete_by_nodes(summary_repo: NodeSummaryRepository):
    """按 node_id 删除摘要。"""
    region = await create_region(summary_repo.db)
    node_id = region.root_node_id

    summary = NodeSummary(
        id=str(uuid.uuid4()),
        node_id=node_id,
        content="摘要",
        message_count=3,
        created_at=naive_utc(utc_now()),
    )
    await summary_repo.save(summary)
    assert await summary_repo.list_by_node(node_id) == [summary]

    await summary_repo.delete_by_nodes([node_id])
    assert await summary_repo.list_by_node(node_id) == []
