from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import Field

from app.deps import get_llm_client, get_operations, get_settings_store
from app.deps_study import Suggestions, get_insights, get_suggestions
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


class Suggestion(ApiModel):
    region_id: KnownId
    answer: str = Field(min_length=3, max_length=160)
    model_version: int = Field(ge=0, strict=True)
    token: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")


@router.get("/nodes/{node_id}/inspiration")
async def suggestion(node_id: str, region_id: str = scope, suggestions: Suggestions = Depends(get_suggestions)):
    with api_errors():
        return await suggestions.read(node_id, region_id)


@router.post("/nodes/{node_id}/inspiration/suggest")
async def suggest(node_id: str, req: Suggestion, suggestions: Suggestions = Depends(get_suggestions),
                  settings=Depends(get_settings_store), client=Depends(get_llm_client),
                  operations=Depends(get_operations)):
    with api_errors():
        return await suggestions.suggest(node_id, req.region_id, req.answer, req.token, req.model_version,
                                         settings, client, operations)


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
