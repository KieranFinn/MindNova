from fastapi import APIRouter, Depends, Query
from pydantic import Field

from app.deps_study import get_knowledge_units, get_study
from services.knowledge_units import KnowledgeUnits
from services.study_service import StudyService
from web.errors import api_errors
from web.schemas.base import ApiModel, KnownId

router = APIRouter(prefix="/api/v1")


class Options(ApiModel):
    region_id: KnownId
    chat: bool | None = Field(None, strict=True)
    model_version: int | None = Field(None, ge=0, strict=True)


class Policy(ApiModel):
    region_id: str
    chat: bool
    has_study: bool
    receiver: str
    model_version: int


@router.get("/nodes/{node_id}/study", response_model=Policy)
async def policy(node_id: str, service: StudyService = Depends(get_study)):
    with api_errors():
        return await service.policy(node_id)


@router.put("/nodes/{node_id}/study", response_model=Policy)
async def revise(node_id: str, req: Options, service: StudyService = Depends(get_study)):
    with api_errors():
        return await service.policy(node_id, change=True, region_id=req.region_id, model_version=req.model_version,
                                    chat=req.chat)


@router.get("/regions/{region_id}/study/{seq}")
async def evidence(region_id: str, seq: int, service: StudyService = Depends(get_study)):
    with api_errors():
        return await service.detail(region_id, seq)


@router.get("/nodes/{node_id}/knowledge/units")
async def knowledge_units(node_id: str, region_id: str = Query(alias="regionId", min_length=1, max_length=64),
                          service: KnowledgeUnits = Depends(get_knowledge_units)):
    with api_errors():
        return await service.read(node_id, region_id)
