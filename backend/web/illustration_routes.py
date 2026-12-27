"""单条回答的图解操作。客户端只声明锚点。服务端沿该回答可见的对话路径收集材料。"""

from fastapi import APIRouter, Depends, Request
from pydantic import ConfigDict, Field

from app.deps import get_answer_illustrations, get_llm_client, get_model_profiles, get_operations
from domain.figures import Figure
from domain.model_profiles import ModelProfiles
from domain.ports import LLMClient
from services.answer_illustration import AnswerIllustrations, Source
from services.operations import Operations, Settle
from services.profile_service import require_model_version
from web.figure_routes import FigureResponse
from web.run_task import run_task
from web.schemas.base import UUID_TEXT, ApiModel, KnownId

router = APIRouter(prefix="/api/v1")


class AnswerRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")

    request_id: str = Field(pattern=UUID_TEXT)
    region_id: KnownId
    message_id: KnownId
    revision: str = Field(pattern=r"^[0-9a-f]{16}$")
    model_version: int = Field(ge=0, strict=True)


@router.post("/nodes/{node_id}/illustrations", response_model=FigureResponse)
async def create_illustration(
    node_id: str, req: AnswerRequest, request: Request,
    service: AnswerIllustrations = Depends(get_answer_illustrations),
    profiles: ModelProfiles = Depends(get_model_profiles),
    model: LLMClient = Depends(get_llm_client),
    operations: Operations = Depends(get_operations),
):
    profile = profiles.chat
    source = Source(node_id, req.region_id, req.message_id, req.revision)

    async def work(settle: Settle) -> Figure:
        require_model_version(profiles.version, req.model_version)
        figure = await service.create(source, profile, model,
                                      progress=lambda name: operations.show_phase(req.request_id, name))
        await settle(figure.id)
        return figure

    async def recall(key: str | None) -> Figure:
        return await service.recall(source, key)

    inputs = {"nodeId": node_id, **req.model_dump()}
    pending = operations.run(req.request_id, req.region_id, "illustration", inputs, work, recall)
    return await run_task(request, pending, model_errors=True)


class LessonRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")

    request_id: str = Field(pattern=UUID_TEXT)
    region_id: KnownId
    figure_revision: int = Field(ge=1, le=2**53 - 1, strict=True)
    model_version: int = Field(ge=0, strict=True)


@router.post("/nodes/{node_id}/figures/{figure_id}/lesson", response_model=FigureResponse)
async def teach_illustration(
    node_id: str, figure_id: str, req: LessonRequest, request: Request,
    service: AnswerIllustrations = Depends(get_answer_illustrations),
    profiles: ModelProfiles = Depends(get_model_profiles),
    model: LLMClient = Depends(get_llm_client),
    operations: Operations = Depends(get_operations),
):
    async def work(settle: Settle) -> Figure:
        require_model_version(profiles.version, req.model_version)
        figure = await service.teach(node_id, req.region_id, figure_id, req.figure_revision, profiles.chat, model,
                                     progress=lambda name: operations.show_phase(req.request_id, name))
        await settle(figure.id)
        return figure

    async def recall(key: str | None) -> Figure:
        return await service.existing(node_id, req.region_id, key or "")

    inputs = {"purpose": "lesson", "nodeId": node_id, "figureId": figure_id, **req.model_dump()}
    pending = operations.run(req.request_id, req.region_id, "illustration", inputs, work, recall)
    return await run_task(request, pending, model_errors=True)
