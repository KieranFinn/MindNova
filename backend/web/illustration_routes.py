"""单条回答的图解操作。客户端只声明锚点。服务端沿该回答可见的对话路径收集材料。"""
from fastapi import APIRouter, Depends
from pydantic import Field

from app.deps import get_answer_illustrations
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
    node_id: str, figure_id: str, req: LessonRequest, job: Generation, rebuild: bool = False,
    service: AnswerIllustrations = Depends(get_answer_illustrations),
):
    return await job.run(req, "illustration",
                         lambda model: service.teach(node_id, req.region_id, figure_id, req.figure_revision, model, rebuild=rebuild),
                         lambda key: service.existing(node_id, req.region_id, key or ""),
                         purpose="rebuild" if rebuild else "lesson", figureId=figure_id)
