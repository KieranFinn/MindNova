from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from app.deps import (
    abstraction_drafts, get_analysis_service, get_export_service,
    get_history_service, get_layout_service, get_node_service, get_operations, get_region_service,
)
from app.deps_study import get_research_regions
from domain.abstraction import ExpectedRoot
from domain.analysis import LayoutPosition
from services.abstraction_drafts import AbstractionDraft
from services.analysis_service import AnalysisService
from services.export_service import ExportService
from services.history_service import HistoryService
from services.layout_service import LayoutService
from services.node_service import NodeService
from services.operations import Operations, Settle
from services.profile_service import require_model_version
from services.region_service import RegionService
from services.research_region import ResearchRegions
from services.space_moves import SpaceState, move_in_region
from web.errors import api_errors
from web.research_routes import local_research
from web.schemas.structure import (
    AbstractionPreview,
    AbstractionRequest,
    ApplyAbstractionRequest,
    CreateChildNodeRequest,
    CreateNodeRequest,
    CreateRegionRequest,
    LayoutRequest,
    LayoutResponse,
    NewNodeRequest,
    NodeResponse,
    NodeTitleRequest,
    PlacementRequest,
    RegionListResponse,
    RegionResponse,
    SpaceMoveRequest,
    SpaceStateRequest,
    StepResponse,
    UpdateRegionRequest,
)

router = APIRouter(prefix="/api/v1")


@router.post("/regions", response_model=RegionResponse)
async def create_region(req: CreateRegionRequest, service: RegionService = Depends(get_region_service)):
    with api_errors(legacy=True):
        return await service.create_region(req.name, req.description, req.id, req.root_node_id)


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
    with api_errors(legacy=True):
        return await service.update_region(region_id, req.name, req.description)


@router.delete("/regions/{region_id}")
async def delete_region(
    region_id: str, service: RegionService = Depends(get_region_service),
    expected: str | None = Query(None, alias="expectedRevision", pattern="^[0-9a-f]{32}$"),
):
    with api_errors(legacy=expected is None):
        deleted = await service.delete_region(region_id, expected_revision=expected)
        if expected is not None:
            return {"status": "ok", "nodeIds": deleted}
        return {"status": "ok"}


@router.get("/regions/{region_id}/export", response_class=Response)
async def export_region(region_id: str, service: ExportService = Depends(get_export_service)):
    with api_errors():
        name, markdown = await service.region_markdown(region_id)
    return Response(
        markdown,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}.md"},
    )


@router.get("/regions/{region_id}/timeline", response_model=list[StepResponse])
async def region_timeline(region_id: str, service: HistoryService = Depends(get_history_service)):
    with api_errors():
        return [
            StepResponse.model_validate({**view.step.__dict__, "texts": view.texts})
            for view in await service.timeline(region_id)
        ]


@router.get("/regions/{region_id}/nodes", response_model=list[NodeResponse])
async def list_nodes(
    region_id: str, request: Request, response: Response,
    service: RegionService = Depends(get_region_service),
    research: ResearchRegions = Depends(get_research_regions),
):
    if await service.get_region(region_id) is None:
        raise HTTPException(404, "区域不存在，可能已被删除")
    nodes = await service.list_nodes_by_region(region_id)
    rounds = await service.node_rounds(nodes)
    counts = {}
    if local_research(request):
        counts = await research.counts(region_id)
        if counts:
            response.headers["Cache-Control"] = "private, no-store"
    return [
        NodeResponse.model_validate({
            **node.__dict__,
            "rounds": rounds.get(node.id, 0),
            "research_count": counts.get(node.id),
        })
        for node in nodes
    ]


@router.post("/regions/{region_id}/nodes", response_model=NodeResponse)
async def create_node(
    region_id: str,
    req: CreateNodeRequest,
    service: NodeService = Depends(get_node_service),
):
    with api_errors(legacy=True):
        return await service.create_node(region_id, req.title, req.parent_id)


@router.post("/nodes/{parent_node_id}/children", response_model=NodeResponse)
async def create_child_node(
    parent_node_id: str,
    req: CreateChildNodeRequest,
    service: NodeService = Depends(get_node_service),
):
    with api_errors():
        return await service.create_child_node(parent_node_id, req.title, req.fork_message_id, req.id, selection=req.selection)


@router.post("/regions/{region_id}/roots", response_model=NodeResponse)
async def add_root(
    region_id: str,
    req: NewNodeRequest,
    service: NodeService = Depends(get_node_service),
):
    with api_errors():
        return await service.add_root(region_id, req.title, req.id)


@router.post("/regions/{region_id}/abstract", response_model=AbstractionPreview)
async def preview_abstraction(
    region_id: str,
    req: AbstractionRequest | None = None,
    nodes: NodeService = Depends(get_node_service),
    analysis: AnalysisService = Depends(get_analysis_service),
    operations: Operations = Depends(get_operations),
):
    """调用一次模型。同一个编号再来一次，只把已有的预览还回去。"""
    expected = None
    inputs = {}
    if req and req.expected_roots is not None:
        expected = [ExpectedRoot(r.id, r.title, r.rounds) for r in req.expected_roots]
        inputs["roots"] = [(r.id, r.title, r.rounds) for r in sorted(expected, key=lambda item: item.id)]

    async def work(settle: Settle) -> AbstractionDraft:
        require_model_version(analysis.model_version, req and req.model_version)
        made = await abstraction_drafts.preview(region_id, nodes, analysis, expected)
        await settle(made.id)
        return made

    async def recall(draft_id: str | None) -> AbstractionDraft:
        return abstraction_drafts.recall(region_id, draft_id)

    with api_errors(model_errors=True):
        draft = await operations.run(req and req.request_id, region_id, "abstract", inputs, work, recall)
        # 先把已完成的模型调用登记为成功，再校验期间是否有变化。旧请求的重读走同样校验，不再付费。
        await abstraction_drafts.recheck(region_id, draft, nodes)
    found = draft.proposal
    return AbstractionPreview(
        draft_id=draft.id if found.parent else None, node_ids=draft.node_ids, parent=found.parent, reason=found.reason,
        siblings=[item.title for item in found.siblings],
        sibling_questions=[item.question for item in found.siblings],
    )


@router.post("/regions/{region_id}/abstract/apply", response_model=NodeResponse)
async def apply_abstraction(
    region_id: str,
    req: ApplyAbstractionRequest,
    nodes: NodeService = Depends(get_node_service),
):
    with api_errors():
        return await abstraction_drafts.apply(region_id, req.draft_id, nodes)


@router.post("/nodes/{node_id}/confirm", response_model=NodeResponse)
async def confirm_virtual(node_id: str, service: NodeService = Depends(get_node_service)):
    with api_errors():
        return await service.confirm_virtual(node_id)


@router.patch("/nodes/{node_id}", response_model=NodeResponse)
async def update_node(
    node_id: str,
    req: NodeTitleRequest,
    service: NodeService = Depends(get_node_service),
):
    with api_errors(legacy=True):
        return await service.update_node(node_id, req.title)


@router.put("/nodes/{node_id}/space")
async def move_in_workspace(node_id: str, req: SpaceMoveRequest, service: NodeService = Depends(get_node_service)):
    def state(value: SpaceStateRequest) -> SpaceState:
        point = (value.point.x, value.point.y) if value.point else None
        return SpaceState(value.placement, value.parent, point)

    with api_errors():
        entry = await move_in_region(
            service, req.region_id, node_id, req.adoption, state(req.before), state(req.after),
            expected_entry=req.expected_entry, restore_entry=req.restore_entry,
        )
        return {"rootNodeId": entry}


@router.put("/nodes/{node_id}/placement", response_model=NodeResponse)
async def place_node(node_id: str, req: PlacementRequest, service: NodeService = Depends(get_node_service)):
    with api_errors():
        return await service.place(
            node_id, req.placement, region_id=req.region_id, companion_id=req.companion_id,
            at=(req.at.x, req.at.y) if req.at is not None else None,
        )


@router.delete("/nodes/{node_id}")
async def delete_node(node_id: str, service: NodeService = Depends(get_node_service)):
    with api_errors(legacy=True):
        await service.delete_node(node_id)
        return {"status": "ok"}


@router.get("/regions/{region_id}/layout", response_model=LayoutResponse)
async def get_layout(region_id: str, service: LayoutService = Depends(get_layout_service)):
    with api_errors():
        return LayoutResponse(positions=await service.get(region_id))


@router.delete("/regions/{region_id}/layout", response_model=LayoutResponse)
async def reset_layout(region_id: str, service: LayoutService = Depends(get_layout_service)):
    with api_errors():
        await service.reset(region_id)
        return LayoutResponse(positions=[])


@router.put("/regions/{region_id}/layout", response_model=LayoutResponse)
async def save_layout(
    region_id: str,
    req: LayoutRequest,
    service: LayoutService = Depends(get_layout_service),
):
    with api_errors():
        positions = await service.save(
            region_id,
            [LayoutPosition(region_id, item.node_id, item.x, item.y) for item in req.positions],
        )
        return LayoutResponse(positions=positions)
