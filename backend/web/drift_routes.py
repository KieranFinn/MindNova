"""偏移查询只读已排队的预判和已提交的节点整理，不发送模型请求。"""
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import Field

from app.deps import DriftActions, get_drift_actions
from web.errors import http_error
from web.schemas.base import ApiModel, KnownId

router = APIRouter(prefix="/api/v1/nodes/{node_id}")


class Decision(ApiModel):
    action: Literal["accept", "dismiss", "undo"]
    proof: str = Field(pattern=r"^[a-f0-9]{32}$")


@router.get("/drift/live/{request_id}")
async def live(node_id: str, request_id: KnownId, actions: DriftActions = Depends(get_drift_actions)):
    return actions.live(node_id, request_id)


@router.get("/drift")
async def status(node_id: str, message: KnownId, actions: DriftActions = Depends(get_drift_actions)):
    return await actions.status(node_id, message)


@router.post("/drift")
async def resolve(node_id: str, req: Decision, actions: DriftActions = Depends(get_drift_actions)):
    try:
        return await actions.resolve(node_id, req.proof, req.action)
    except ValueError as exc:
        raise http_error(exc) from exc
