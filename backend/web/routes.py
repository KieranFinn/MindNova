from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Response

from app.deps import get_export_service, get_layout_service, get_node_service, get_region_service
from domain.analysis import LayoutPosition
from services.export_service import ExportService
from services.layout_service import LayoutService
from services.node_service import NodeService
from services.region_service import RegionService
from web.errors import http_error
from web.schemas import (
    CreateChildNodeRequest,
    CreateNodeRequest,
    CreateRegionRequest,
    LayoutRequest,
    LayoutResponse,
    NodeResponse,
    RegionListResponse,
    RegionResponse,
    UpdateNodeRequest,
    UpdateRegionRequest,
)

router = APIRouter(prefix="/api/v1")


@router.post("/regions", response_model=RegionResponse)
async def create_region(req: CreateRegionRequest, service: RegionService = Depends(get_region_service)):
    try:
        return await service.create_region(req.name, req.description)
    except ValueError as error:
        raise http_error(error, legacy=True)


@router.get("/regions", response_model=RegionListResponse)
async def list_regions(service: RegionService = Depends(get_region_service)):
    return RegionListResponse(regions=await service.list_regions())


@router.get("/regions/{region_id}", response_model=RegionResponse)
async def get_region(region_id: str, service: RegionService = Depends(get_region_service)):
    region = await service.get_region(region_id)
    if region is None:
        raise HTTPException(404, "区域不存在，可能已被删除")
    return region


@router.patch("/regions/{region_id}", response_model=RegionResponse)
async def update_region(
    region_id: str,
    req: UpdateRegionRequest,
    service: RegionService = Depends(get_region_service),
):
    try:
        return await service.update_region(region_id, req.name, req.description)
    except ValueError as error:
        raise http_error(error, legacy=True)


@router.delete("/regions/{region_id}")
async def delete_region(region_id: str, service: RegionService = Depends(get_region_service)):
    try:
        await service.delete_region(region_id)
        return {"status": "ok"}
    except ValueError as error:
        raise http_error(error, legacy=True)


@router.get("/regions/{region_id}/export", response_class=Response)
async def export_region(region_id: str, service: ExportService = Depends(get_export_service)):
    try:
        name, markdown = await service.region_markdown(region_id)
    except ValueError as error:
        raise http_error(error)
    return Response(
        markdown,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}.md"},
    )


@router.get("/regions/{region_id}/nodes", response_model=list[NodeResponse])
async def list_nodes(region_id: str, service: RegionService = Depends(get_region_service)):
    if await service.get_region(region_id) is None:
        raise HTTPException(404, "区域不存在，可能已被删除")
    stats = await service.node_stats(region_id)
    return [
        NodeResponse.model_validate({
            **node.__dict__,
            # 数完之后才新建的节点还没有统计，当作刚开始
            "rounds": stats[node.id].rounds if node.id in stats else 0,
            "knowledge_count": stats[node.id].knowledge if node.id in stats else 0,
        })
        for node in await service.list_nodes_by_region(region_id)
    ]


@router.post("/regions/{region_id}/nodes", response_model=NodeResponse)
async def create_node(
    region_id: str,
    req: CreateNodeRequest,
    service: NodeService = Depends(get_node_service),
):
    try:
        return await service.create_node(region_id, req.title, req.parent_id)
    except ValueError as error:
        raise http_error(error, legacy=True)


@router.post("/nodes/{parent_node_id}/children", response_model=NodeResponse)
async def create_child_node(
    parent_node_id: str,
    req: CreateChildNodeRequest,
    service: NodeService = Depends(get_node_service),
):
    try:
        return await service.create_child_node(parent_node_id, req.title, req.fork_message_id)
    except ValueError as error:
        raise http_error(error)


@router.patch("/nodes/{node_id}", response_model=NodeResponse)
async def update_node(
    node_id: str,
    req: UpdateNodeRequest,
    service: NodeService = Depends(get_node_service),
):
    try:
        return await service.update_node(node_id, req.title)
    except ValueError as error:
        raise http_error(error, legacy=True)


@router.delete("/nodes/{node_id}")
async def delete_node(node_id: str, service: NodeService = Depends(get_node_service)):
    try:
        await service.delete_node(node_id)
        return {"status": "ok"}
    except ValueError as error:
        raise http_error(error, legacy=True)


@router.get("/regions/{region_id}/layout", response_model=LayoutResponse)
async def get_layout(region_id: str, service: LayoutService = Depends(get_layout_service)):
    try:
        return LayoutResponse(positions=await service.get(region_id))
    except ValueError as error:
        raise http_error(error)


@router.delete("/regions/{region_id}/layout", response_model=LayoutResponse)
async def reset_layout(region_id: str, service: LayoutService = Depends(get_layout_service)):
    try:
        await service.reset(region_id)
        return LayoutResponse(positions=[])
    except ValueError as error:
        raise http_error(error)


@router.put("/regions/{region_id}/layout", response_model=LayoutResponse)
async def save_layout(
    region_id: str,
    req: LayoutRequest,
    service: LayoutService = Depends(get_layout_service),
):
    try:
        positions = await service.save(
            region_id,
            [LayoutPosition(region_id, item.node_id, item.x, item.y) for item in req.positions],
        )
        return LayoutResponse(positions=positions)
    except ValueError as error:
        raise http_error(error)
