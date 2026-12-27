"""视图不会修改探索树，只有确认相关的写请求才会产生演化步骤。"""
from dataclasses import asdict
from typing import Annotated, Awaitable, Callable

from fastapi import APIRouter, Depends, Query
from pydantic import ConfigDict, Field

from app.deps import get_discovery_service, get_graph_views, get_operations
from domain.graph_view import GraphView, Template, TopicGroup, ViewName
from domain.history import positions_data
from domain.operation import Action
from domain.ports import LLMError
from services.discovery_service import DiscoveryService
from services.graph_views import GraphViews
from services.operations import Operations
from web.errors import http_error
from web.schemas.base import ApiModel, KnownId, UUID_TEXT

router = APIRouter(prefix="/api/v1/regions/{region_id}/views")
Views = Annotated[GraphViews, Depends(get_graph_views)]
Ledger = Annotated[Operations, Depends(get_operations)]


class Strict(ApiModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Mutation(Strict):
    request_id: str = Field(pattern=UUID_TEXT)
    expected_version: int = Field(ge=0, strict=True)


class Position(Strict):
    node_id: KnownId
    x: float = Field(ge=-1e7, le=1e7)
    y: float = Field(ge=-1e7, le=1e7)


class Group(Strict):
    id: str = Field(pattern=UUID_TEXT)
    name: str = Field(min_length=1, max_length=40)
    members: list[KnownId] = Field(min_length=2, max_length=5000)


class Edit(Mutation):
    positions: list[Position] | None = Field(None, min_length=1, max_length=5000)
    groups: list[Group] | None = Field(None, max_length=1000)
    template: Template | None = None


class SelectParents(Strict):
    node_ids: list[KnownId] | None = Field(None, min_length=1, max_length=5000)
    pinned_parents: dict[KnownId, KnownId | None] | None = Field(None, max_length=5000)
    use_vectors: bool = Field(False, strict=True)
    root_threshold: float = Field(.65, ge=0, le=1)


class ApplyTree(Mutation):
    draft_id: KnownId


def response(state: GraphView) -> dict:
    return {**state.outline(), **positions_data(state.positions)}


async def _store(
    region: str, view: ViewName, request: Mutation, service: GraphViews, ledger: Operations,
    action: Action, change: Callable[[], Awaitable[GraphView]],
) -> dict:
    async def work(settle):
        state = await change()
        await settle(str(state.version))
        return response(state)

    async def recall(_):
        return response(await service.read(region, view))

    try:
        return await ledger.local(
            request.request_id, region, action, {**request.model_dump(), "view": view}, work, recall,
        )
    except ValueError as error:
        raise http_error(error) from error


@router.get("/{view}")
async def get(region_id: str, view: ViewName, service: Views):
    try:
        return response(await service.read(region_id, view))
    except ValueError as error:
        raise http_error(error) from error


@router.put("/{view}")
async def save(region_id: str, view: ViewName, body: Edit, service: Views, operations: Ledger):
    async def change():
        positions = None
        groups = None
        if body.positions is not None:
            positions = {item.node_id: (item.x, item.y) for item in body.positions}
            if len(positions) != len(body.positions):
                raise ValueError("节点坐标不能重复")
        if body.groups is not None:
            groups = [TopicGroup(item.id, item.name.strip(), item.members) for item in body.groups]
        return await service.change(region_id, view, body.expected_version, positions, groups, body.template)

    kind = "group" if body.groups is not None else "view_move" if body.positions is not None else "view_tree"
    return await _store(region_id, view, body, service, operations, kind, change)


@router.delete("/{view}")
async def tidy(
    region_id: str, view: ViewName, service: Views, operations: Ledger,
    request_id: Annotated[str, Query(alias="requestId", pattern=UUID_TEXT)],
    expected_version: Annotated[int, Query(alias="expectedVersion", ge=0)],
):
    return await _store(
        region_id, view, Mutation(request_id=request_id, expected_version=expected_version), service, operations,
        "view_tidy", lambda: service.change(region_id, view, expected_version, tidy=True),
    )


@router.post("/hierarchy/preview")
async def preview(
    region_id: str, body: SelectParents, service: Views,
    discovery: DiscoveryService = Depends(get_discovery_service),
):
    try:
        result = await service.preview(region_id, body.pinned_parents, body.root_threshold, body.node_ids,
                                       discovery if body.use_vectors else None)
    except (ValueError, LLMError) as error:
        raise http_error(error) from error
    return {
        "draftId": result.id, "revision": result.revision, "version": result.state.version,
        "roots": result.state.roots, "pinnedParents": result.state.pinned,
        "primaryEdges": [asdict(item) for item in result.state.primary],
        "secondaryEdges": [asdict(item) for item in result.secondary], "conflicts": [], "note": result.note,
    }


@router.post("/hierarchy/apply")
async def apply(region_id: str, body: ApplyTree, service: Views, operations: Ledger):
    return await _store(
        region_id, "hierarchy", body, service, operations, "view_tree",
        lambda: service.apply(region_id, body.expected_version, body.draft_id),
    )
