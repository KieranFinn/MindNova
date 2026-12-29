"""当前节点内嵌图示的当前现场和手动调节，不调用模型。"""

from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import ConfigDict, Field

from app.deps import get_figure_service
from domain.figure_specs import Spec
from services.figure_service import FigureService
from web.errors import api_errors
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
    framework: str


class EditRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(ge=1, le=2**53 - 1, strict=True)
    action: Literal["draft"]
    state: Spec
    request_id: KnownId


@router.get("", response_model=list[FigureResponse])
async def list_figures(
    node_id: str, region_id: str | None = Query(None, alias="regionId", max_length=64),
    service: FigureService = Depends(get_figure_service),
):
    with api_errors():
        return await service.list_for(node_id, region_id)


@router.put("/{figure_id}", response_model=FigureResponse)
async def edit(
    node_id: str, figure_id: str, req: EditRequest, region_id: str | None = Query(None, alias="regionId", max_length=64),
    service: FigureService = Depends(get_figure_service),
):
    with api_errors():
        return await service.change(
            node_id, figure_id, req.revision, req.request_id, req.state, region_id,
        )


class Prediction(ApiModel):
    model_config = ConfigDict(extra="forbid")
    framework: str = Field(pattern=r"^[0-9a-f]{32}$")
    version: int = Field(ge=1, le=2**53-1, strict=True)
    request_id: KnownId
    probe_id: KnownId
    choice: str = Field(pattern="^(lt|eq|gt)$")
    params: Spec = Field(max_length=6)
    series: list[float] | None = Field(None, max_length=32)


@router.get("/{figure_id}/predictions")
async def predictions(node_id: str, figure_id: str, region_id: str | None = Query(None, alias="regionId", max_length=64),
                      service: FigureService = Depends(get_figure_service)):
    with api_errors():
        return await service.predictions(node_id, figure_id, region_id)


@router.post("/{figure_id}/predictions")
async def predict(node_id: str, figure_id: str, req: Prediction,
                  region_id: str | None = Query(None, alias="regionId", max_length=64),
                  service: FigureService = Depends(get_figure_service)):
    with api_errors():
        return await service.verify(node_id, figure_id, region_id, **req.model_dump())
