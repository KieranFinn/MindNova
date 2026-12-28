from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import Field

from app.deps_study import get_insights
from services.insight_service import InsightService
from web.errors import api_errors
from web.schemas.base import ApiModel, KnownId

router = APIRouter(prefix="/api/v1")
scope = Query(alias="regionId", min_length=1, max_length=64)


class Preference(ApiModel):
    region_id: KnownId
    observe: bool | None = Field(None, strict=True)
    enabled: bool | None = Field(None, strict=True)


class Activity(ApiModel):
    region_id: KnownId
    token: str = Field(pattern=r"^[a-f0-9]{32}$")
    action: Literal["shown", "open", "fill", "dismiss", "reject", "restore"]


@router.get("/nodes/{node_id}/inspiration")
async def suggestion(node_id: str, region_id: str = scope, service: InsightService = Depends(get_insights)):
    with api_errors():
        return await service.read(node_id, region_id)


@router.get("/nodes/{node_id}/reflection")
async def reflection(node_id: str, region_id: str = scope, service: InsightService = Depends(get_insights)):
    with api_errors():
        return await service.read(node_id, region_id, full=True)


@router.put("/nodes/{node_id}/inspiration")
async def configure(node_id: str, req: Preference, service: InsightService = Depends(get_insights)):
    with api_errors():
        await service.configure(node_id, req.region_id, req.observe, req.enabled)
        return {"ok": True}


@router.post("/nodes/{node_id}/inspiration")
async def event(node_id: str, req: Activity, service: InsightService = Depends(get_insights)):
    with api_errors():
        await service.note(node_id, req.region_id, req.token, req.action)
        return {"ok": True}
