from fastapi import APIRouter, Depends
from pydantic import Field

from app.deps_study import get_study
from services.study_service import StudyService
from web.errors import api_errors
from web.schemas.base import ApiModel, KnownId

router = APIRouter(prefix="/api/v1")


class Options(ApiModel):
    region_id: KnownId
    chat: bool | None = Field(None, strict=True)
    suggest_cards: bool | None = Field(None, strict=True)
    model_version: int | None = Field(None, ge=0, strict=True)


class Policy(ApiModel):
    region_id: str
    chat: bool
    suggest_cards: bool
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
                                    chat=req.chat, cards=req.suggest_cards)


@router.get("/regions/{region_id}/study/{seq}")
async def evidence(region_id: str, seq: int, service: StudyService = Depends(get_study)):
    with api_errors():
        return await service.detail(region_id, seq)
