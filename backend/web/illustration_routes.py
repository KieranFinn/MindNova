"""单条回答的图解操作。客户端只声明锚点。服务端沿该回答可见的对话路径收集材料。"""
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import Field

from app.deps import get_answer_illustrations
from services.answer_context import AnswerModel
from services.answer_illustration import AnswerIllustrations
from web.answer_task import AnswerRequest, Generation, GenerationRequest
from web.figure_routes import FigureResponse

router = APIRouter(prefix="/api/v1")


@router.post("/nodes/{node_id}/illustrations", response_model=FigureResponse)
async def create_illustration(
    node_id: str, req: AnswerRequest, job: Generation, service: AnswerIllustrations = Depends(get_answer_illustrations),
):
    source = req.source(node_id)
    return await job.run(req, "illustration", lambda model: service.create(source, model),
                         lambda key: service.recall(source, key))


class LessonRequest(GenerationRequest):
    figure_revision: int = Field(ge=1, le=2**53 - 1, strict=True)


@router.post("/nodes/{node_id}/figures/{figure_id}/lesson", response_model=FigureResponse)
async def teach_illustration(
    node_id: str, figure_id: str, req: LessonRequest, job: Generation,
    part: Literal["story", "rebuild", "probes", "paths"] = "story",
    service: AnswerIllustrations = Depends(get_answer_illustrations),
):
    target = (node_id, req.region_id, figure_id, req.figure_revision)

    def work(model: AnswerModel):
        return service.link(*target, model) if part == "paths" else service.teach(*target, model, part=part)

    # 补写讲解沿用原来的请求指纹，升级前的回执仍能找回。
    return await job.run(req, "illustration", work, lambda key: service.existing(node_id, req.region_id, key or ""),
                         purpose="lesson" if part == "story" else part, figureId=figure_id)
