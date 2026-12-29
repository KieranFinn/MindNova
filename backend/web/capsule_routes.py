from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import ConfigDict, Field

from app.deps import get_capsule_service
from domain.node import Node
from services.capsule_service import CapsuleService
from web.errors import api_errors
from web.schemas.base import ApiModel, UUID_TEXT
from web.schemas.structure import AdoptCapsuleRequest, NewNodeRequest, NodeResponse

router = APIRouter(prefix="/api/v1")


class ReturnRequest(ApiModel):
    allow_continued: bool = Field(default=False, strict=True)
    expected_version: int = Field(gt=0, strict=True)
    request_id: Annotated[str, Field(pattern=UUID_TEXT)]


class CreateCapsuleRequest(NewNodeRequest):
    model_config = ConfigDict(extra="forbid")


class SearchRequest(ApiModel):
    query: str = Field(min_length=1, max_length=120)


class SearchHit(ApiModel):
    id: str
    excerpt: str | None


def _response(node: Node, rounds: int) -> NodeResponse:
    return NodeResponse.model_validate({**node.__dict__, "rounds": rounds})


@router.get("/capsules", response_model=list[NodeResponse])
async def list_capsules(service: CapsuleService = Depends(get_capsule_service)):
    return [_response(node, rounds) for node, rounds in await service.queue()]


@router.post("/capsules/search", response_model=list[SearchHit])
async def search_capsules(req: SearchRequest, service: CapsuleService = Depends(get_capsule_service)):
    with api_errors():
        return [SearchHit(id=key, excerpt=excerpt) for key, excerpt in await service.search(req.query)]


@router.post("/capsules/{capsule_id}/recall", response_model=NodeResponse)
async def recall_capsule(capsule_id: str, service: CapsuleService = Depends(get_capsule_service)):
    with api_errors():
        return _response(*await service.recall(capsule_id))


@router.post("/capsules", response_model=NodeResponse)
async def create_capsule(
    req: CreateCapsuleRequest, service: CapsuleService = Depends(get_capsule_service),
):
    with api_errors():
        return await service.create(req.title, req.id)


@router.delete("/capsules/{capsule_id}")
async def delete_capsule(capsule_id: str, service: CapsuleService = Depends(get_capsule_service)):
    with api_errors():
        await service.delete(capsule_id)
        return {"status": "ok"}


@router.post("/capsules/{capsule_id}/adopt", response_model=NodeResponse)
async def adopt_capsule(
    capsule_id: str, req: AdoptCapsuleRequest, service: CapsuleService = Depends(get_capsule_service)
):
    with api_errors():
        place = (req.x, req.y) if req.x is not None and req.y is not None else None
        return _response(*await service.adopt(capsule_id, req.region_id, place, req.confirm_references, req.placement))


@router.post("/nodes/{node_id}/return-to-capsules", response_model=NodeResponse)
async def return_capsule(node_id: str, req: ReturnRequest, service: CapsuleService = Depends(get_capsule_service)):
    with api_errors():
        return _response(*await service.return_to_queue(
            node_id, req.expected_version, req.request_id, allow_continued=req.allow_continued,
        ))
