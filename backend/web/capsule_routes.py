from fastapi import APIRouter, Depends

from app.deps import get_capsule_service
from services.capsule_service import CapsuleService
from web.errors import http_error
from web.schemas.structure import AdoptCapsuleRequest, NewNodeRequest, NodeResponse

router = APIRouter(prefix="/api/v1/capsules")


@router.get("", response_model=list[NodeResponse])
async def list_capsules(service: CapsuleService = Depends(get_capsule_service)):
    return [NodeResponse.model_validate({**node.__dict__, "rounds": rounds}) for node, rounds in await service.queue()]


@router.post("", response_model=NodeResponse)
async def create_capsule(req: NewNodeRequest, service: CapsuleService = Depends(get_capsule_service)):
    try:
        return await service.create(req.title, req.id)
    except ValueError as error:
        raise http_error(error)


@router.delete("/{capsule_id}")
async def delete_capsule(capsule_id: str, service: CapsuleService = Depends(get_capsule_service)):
    try:
        await service.delete(capsule_id)
        return {"status": "ok"}
    except ValueError as error:
        raise http_error(error)


@router.post("/{capsule_id}/adopt", response_model=NodeResponse)
async def adopt_capsule(
    capsule_id: str, req: AdoptCapsuleRequest, service: CapsuleService = Depends(get_capsule_service)
):
    try:
        place = (req.x, req.y) if req.x is not None and req.y is not None else None
        return await service.adopt(capsule_id, req.region_id, place)
    except ValueError as error:
        raise http_error(error)
