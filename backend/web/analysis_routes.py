import json

from fastapi import APIRouter, Depends, Query
from sse_starlette.sse import EventSourceResponse

from app.deps import get_analysis_service
from domain.knowledge_search import KnowledgeMatch
from domain.ports import LLMError
from services.analysis_service import AnalysisService, ReportView
from web.errors import http_error, stream_error
from web.schemas import (
    AnalysisRequest,
    FollowUpsResponse,
    KnowledgeResponse,
    ReportResponse,
    SourceResponse,
)

router = APIRouter(prefix="/api/v1")


@router.post("/nodes/{node_id}/follow-ups", response_model=FollowUpsResponse)
async def follow_ups(
    node_id: str,
    req: AnalysisRequest,
    service: AnalysisService = Depends(get_analysis_service),
):
    try:
        return FollowUpsResponse(questions=await service.follow_ups(node_id, req.message_id))
    except (ValueError, LLMError) as error:
        raise http_error(error)


@router.get("/nodes/{node_id}/knowledge", response_model=list[KnowledgeResponse])
async def get_knowledge(
    node_id: str,
    query: str | None = None,
    q: str | None = None,
    limit: int = Query(20, ge=1, le=50),
    service: AnalysisService = Depends(get_analysis_service),
):
    try:
        question = (query if query is not None else q or "").strip()
        if question:
            matches = await service.search_knowledge(node_id, question, limit)
            return [_match_response(match) for match in matches]
        return await service.list_knowledge(node_id)
    except ValueError as error:
        raise http_error(error)


@router.post("/nodes/{node_id}/knowledge", response_model=list[KnowledgeResponse])
async def extract_knowledge(
    node_id: str,
    req: AnalysisRequest,
    service: AnalysisService = Depends(get_analysis_service),
):
    try:
        return await service.extract_knowledge(node_id, req.message_id)
    except (ValueError, LLMError) as error:
        raise http_error(error)


@router.delete("/nodes/{node_id}/knowledge/{card_id}")
async def delete_knowledge(
    node_id: str,
    card_id: str,
    service: AnalysisService = Depends(get_analysis_service),
):
    try:
        await service.delete_knowledge(node_id, card_id)
        return {"status": "ok"}
    except ValueError as error:
        raise http_error(error)


@router.get("/regions/{region_id}/analysis/bigbang", response_model=ReportResponse | None)
async def get_bigbang(region_id: str, service: AnalysisService = Depends(get_analysis_service)):
    try:
        report = await service.latest_bigbang(region_id)
        return _report_response(await service.describe_report(report)) if report else None
    except ValueError as error:
        raise http_error(error)


@router.post("/regions/{region_id}/analysis/bigbang")
async def generate_bigbang(region_id: str, service: AnalysisService = Depends(get_analysis_service)):
    async def event_generator():
        yield _progress("snapshot", 20)
        try:
            yield _progress("model", 55)
            report = await service.generate_bigbang(region_id)
            response = _report_response(await service.describe_report(report))
            yield _progress("saved", 100)
            yield {"event": "report", "data": response.model_dump_json(by_alias=True)}
        except Exception as error:
            payload = stream_error(error, "analysis_failed")
            yield {"event": "error", "data": json.dumps(payload, ensure_ascii=False)}

    return EventSourceResponse(event_generator())


def _progress(stage: str, progress: int) -> dict[str, str]:
    return {"event": "progress", "data": json.dumps({"stage": stage, "progress": progress})}


def _match_response(match: KnowledgeMatch) -> KnowledgeResponse:
    return KnowledgeResponse.model_validate({
        **match.card.__dict__,
        "score": match.score,
        "matched_keywords": list(match.matched_keywords),
    })


def _report_response(view: ReportView) -> ReportResponse:
    return ReportResponse.model_validate({
        **view.report.__dict__,
        "sources": [SourceResponse.model_validate(source) for source in view.sources],
        "new_rounds": view.new_rounds,
    })
