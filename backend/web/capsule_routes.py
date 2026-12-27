from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import Field

from app.deps import get_capsule_service, get_context_estimator, get_reference_service
from domain.node import Node
from services.capsule_references import ReferenceService
from services.capsule_service import CapsuleService
from services.context_estimate import ContextEstimator
from web.errors import http_error
from web.schemas.base import ApiModel, KnownId, UUID_TEXT
from web.schemas.structure import AdoptCapsuleRequest, NewNodeRequest, NodeResponse
from web.schemas.talk import ReferenceRequest

router = APIRouter(prefix="/api/v1")


class ReturnRequest(ApiModel):
    expected_version: int = Field(gt=0, strict=True)
    request_id: Annotated[str, Field(pattern=UUID_TEXT)]


class CreateCapsuleRequest(NewNodeRequest, ReferenceRequest):
    question: str | None = Field(default=None, max_length=200_000)


class PreviewRequest(ApiModel):
    region_id: KnownId
    question: str = Field(min_length=1, max_length=200_000)
    starting: bool = False


class CandidateResponse(ApiModel):
    id: str
    node_title: str
    content: str


class PreviewResponse(ApiModel):
    draft_id: str
    region_name: str
    items: list[CandidateResponse]
    recipient: str
    remote: bool
    profile_name: str


def _response(node: Node, rounds: int) -> NodeResponse:
    return NodeResponse.model_validate({**node.__dict__, "rounds": rounds})


@router.get("/capsules", response_model=list[NodeResponse])
async def list_capsules(service: CapsuleService = Depends(get_capsule_service)):
    return [_response(node, rounds) for node, rounds in await service.queue()]


@router.post("/capsules", response_model=NodeResponse)
async def create_capsule(
    req: CreateCapsuleRequest, service: CapsuleService = Depends(get_capsule_service),
    references: ReferenceService = Depends(get_reference_service), estimate: ContextEstimator = Depends(get_context_estimator),
):
    try:
        selection = req.selection()
        if not selection:
            return await service.create(req.title, req.id)
        if not req.id or not req.question:
            raise ValueError("请先确认新胶囊的问题和参考资料")
        material = await references.material(req.id, req.question, selection, starting=True, for_update=True)
        estimate.contexts.assert_fits(req.question.strip(), reference=material)
        node = await service.create(req.title, req.id)
        references.activate(node, selection, material)
        return node
    except ValueError as error:
        raise http_error(error)


@router.post("/capsules/{capsule_id}/references/preview", response_model=PreviewResponse)
async def preview_references(
    capsule_id: str, req: PreviewRequest, service: ReferenceService = Depends(get_reference_service),
):
    try:
        return await service.preview(capsule_id, req.region_id, req.question, req.starting)
    except ValueError as error:
        raise http_error(error)


@router.delete("/capsules/{capsule_id}")
async def delete_capsule(capsule_id: str, service: CapsuleService = Depends(get_capsule_service)):
    try:
        await service.delete(capsule_id)
        return {"status": "ok"}
    except ValueError as error:
        raise http_error(error)


@router.post("/capsules/{capsule_id}/adopt", response_model=NodeResponse)
async def adopt_capsule(
    capsule_id: str, req: AdoptCapsuleRequest, service: CapsuleService = Depends(get_capsule_service)
):
    try:
        place = (req.x, req.y) if req.x is not None and req.y is not None else None
        return _response(*await service.adopt(capsule_id, req.region_id, place, req.confirm_references))
    except ValueError as error:
        raise http_error(error)


@router.post("/nodes/{node_id}/return-to-capsules", response_model=NodeResponse)
async def return_capsule(node_id: str, req: ReturnRequest, service: CapsuleService = Depends(get_capsule_service)):
    try:
        return _response(*await service.return_to_queue(node_id, req.expected_version, req.request_id))
    except ValueError as error:
        raise http_error(error)
