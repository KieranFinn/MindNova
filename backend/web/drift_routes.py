"""偏移查询只读已排队的预判和已提交的节点整理，不发送模型请求。"""
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import Field

from app.deps import get_drift_service
from services.node_drift import DriftService
from web.errors import http_error
from web.schemas.base import ApiModel, KnownId

router = APIRouter(prefix="/api/v1/nodes/{node_id}")


class Decision(ApiModel):
    action: Literal["accept", "dismiss", "undo"]
    proof: str = Field(pattern=r"^[a-f0-9]{32}$")


@router.get("/drift/live/{request_id}")
async def live(request: Request, node_id: str, request_id: KnownId, service: DriftService = Depends(get_drift_service)):
    reviews = getattr(request.app.state, "node_reviews", None)
    return reviews.preview(service.store.engine, node_id, request_id) if reviews else {"waiting": True}


@router.get("/drift")
async def status(request: Request, node_id: str, message: KnownId, service: DriftService = Depends(get_drift_service)):
    result = await service.status(node_id, message)
    if result is not None:
        return result
    reviews = getattr(request.app.state, "node_reviews", None)
    return {"waiting":bool(reviews and (service.store.engine, node_id) in reviews.tasks)}


@router.post("/drift")
async def resolve(node_id: str, req: Decision, service: DriftService = Depends(get_drift_service)):
    try:
        return await service.resolve(node_id, req.proof, req.action)
    except ValueError as exc:
        raise http_error(exc) from exc
