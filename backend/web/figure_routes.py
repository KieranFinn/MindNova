"""当前节点内嵌图示的现场、历史和手动调节，不调用模型。"""

from fastapi import APIRouter, Depends, Query
from pydantic import ConfigDict, Field

from app.deps import get_figure_service
from domain.figure_specs import Spec
from domain.figures import Action, Source
from services.figure_service import FigureService
from web.errors import http_error
from web.schemas.base import ApiModel, KnownId

router = APIRouter(prefix="/api/v1/nodes/{node_id}/figures")


class AnchorResponse(ApiModel):
    message_id: str
    slot: int
    version: int


class FigureResponse(ApiModel):
    id: str
    node_id: str
    revision: int
    version: int
    spec: Spec
    state: Spec
    anchors: list[AnchorResponse]


class VersionResponse(ApiModel):
    version: int
    spec: Spec
    state: Spec
    source: Source


class EditRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(ge=1, le=2**53 - 1, strict=True)
    action: Action
    state: Spec | None = None
    version: int | None = Field(None, ge=1, le=2**53 - 1, strict=True)
    request_id: KnownId


@router.get("", response_model=list[FigureResponse])
async def list_figures(
    node_id: str, region_id: str | None = Query(None, alias="regionId", max_length=64),
    service: FigureService = Depends(get_figure_service),
):
    try:
        return await service.list_for(node_id, region_id)
    except ValueError as error:
        raise http_error(error)


@router.get("/{figure_id}/versions", response_model=list[VersionResponse])
async def list_versions(
    node_id: str, figure_id: str, region_id: str | None = Query(None, alias="regionId", max_length=64),
    service: FigureService = Depends(get_figure_service),
):
    try:
        return await service.history(node_id, figure_id, region_id)
    except ValueError as error:
        raise http_error(error)


@router.put("/{figure_id}", response_model=FigureResponse)
async def edit(
    node_id: str, figure_id: str, req: EditRequest, region_id: str | None = Query(None, alias="regionId", max_length=64),
    service: FigureService = Depends(get_figure_service),
):
    try:
        return await service.change(
            node_id, figure_id, req.revision, req.request_id, req.action, req.state, req.version, region_id,
        )
    except ValueError as error:
        raise http_error(error)
