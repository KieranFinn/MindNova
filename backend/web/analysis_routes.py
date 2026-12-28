import json
import uuid

from fastapi import APIRouter, Depends, Query
from sse_starlette.sse import EventSourceResponse

from app.deps import follow_up_results, get_analysis_service, get_operations
from app.deps import get_settings_store
from domain.knowledge_search import KnowledgeMatch
from domain.operation import fingerprint_of
from domain.ports import ModelSettingsStore
from services.analysis_service import AnalysisService, ReportView
from services.errors import NotFoundError
from services.operations import Operations, Settle
from services.profile_service import require_model_version
from web.errors import api_errors, stream_error
from web.schemas.analysis import AnalysisRequest, FollowUpsResponse, KnowledgeResponse, BigBangRequest, ReportResponse, SourceResponse
from web.schemas.base import UUID_TEXT

router = APIRouter(prefix="/api/v1")


@router.get("/nodes/{node_id}/follow-ups", response_model=FollowUpsResponse)
async def recover_follow_ups(
    node_id: str,
    request_id: str = Query(alias="requestId", pattern=UUID_TEXT),
    message_id: str = Query(alias="messageId", min_length=1),
    service: AnalysisService = Depends(get_analysis_service),
    operations: Operations = Depends(get_operations),
):
    with api_errors():
        region_id = await service.region_of(node_id)
        record = await operations.get(request_id)
        asked = fingerprint_of({"node": node_id, "message": message_id})
        if (record.action, record.region_id, record.state, record.fingerprint) != ("follow_ups", region_id, "committed", asked):
            raise NotFoundError("没有这次请求对应的追问建议")
        return FollowUpsResponse(questions=follow_up_results.recall(region_id, record.result_id))


@router.post("/nodes/{node_id}/follow-ups", response_model=FollowUpsResponse)
async def follow_ups(
    node_id: str,
    req: AnalysisRequest,
    service: AnalysisService = Depends(get_analysis_service),
    operations: Operations = Depends(get_operations),
):
    with api_errors(model_errors=True):
        region_id = await service.region_of(node_id)

        async def work(settle: Settle) -> list[str]:
            require_model_version(service.model_version, req.model_version)
            questions, key = await service.follow_ups(node_id, req.message_id), str(uuid.uuid4())
            await settle(key)
            return follow_up_results.keep(region_id, key, questions)

        async def recall(key: str | None) -> list[str]:
            return follow_up_results.recall(region_id, key)

        asked = {"node": node_id, "message": req.message_id}
        return FollowUpsResponse(questions=await operations.run(req.request_id, region_id, "follow_ups", asked, work, recall))


@router.get("/nodes/{node_id}/knowledge", response_model=list[KnowledgeResponse])
async def get_knowledge(
    node_id: str,
    query: str | None = None,
    q: str | None = None,
    limit: int = Query(20, ge=1, le=50),
    service: AnalysisService = Depends(get_analysis_service),
):
    with api_errors():
        question = (query if query is not None else q or "").strip()
        if question:
            matches = await service.search_knowledge(node_id, question, limit)
            return [_match_response(match) for match in matches]
        return await service.list_knowledge(node_id)


@router.post("/nodes/{node_id}/knowledge", response_model=list[KnowledgeResponse])
async def extract_knowledge(
    node_id: str,
    req: AnalysisRequest,
    service: AnalysisService = Depends(get_analysis_service),
    operations: Operations = Depends(get_operations),
):
    async def work(settle: Settle):
        require_model_version(service.model_version, req.model_version)
        return await service.extract_knowledge(node_id, req.message_id, settle)

    with api_errors(model_errors=True):
        return await operations.run(
            req.request_id, await service.region_of(node_id), "knowledge", {"node": node_id, "message": req.message_id},
            work, lambda _: service.list_knowledge(node_id),
        )


@router.delete("/nodes/{node_id}/knowledge/{card_id}")
async def delete_knowledge(
    node_id: str,
    card_id: str,
    version: int | None = Query(None, ge=1),
    service: AnalysisService = Depends(get_analysis_service),
):
    with api_errors():
        await service.delete_knowledge(node_id, card_id, version)
        return {"status": "ok"}


@router.get("/regions/{region_id}/analysis/bigbang/opportunity")
async def inspect_bigbang(
    region_id: str,
    previous: str | None = Query(None, pattern=r"^[0-9a-f]{32}$"),
    service: AnalysisService = Depends(get_analysis_service),
):
    """只读本地动作。返回可核对的实际选材，生成必须另行由用户确认。"""
    with api_errors():
        return await service.bigbang.inspect(region_id, previous)


@router.get("/regions/{region_id}/analysis/bigbang", response_model=ReportResponse | None)
async def get_bigbang(
    region_id: str,
    request_id: str | None = Query(None, alias="requestId", pattern=UUID_TEXT),
    report_id: str | None = Query(None, alias="reportId", min_length=1, max_length=128),
    service: AnalysisService = Depends(get_analysis_service),
    operations: Operations = Depends(get_operations),
):
    with api_errors():
        if request_id is None:
            report = await service.report(region_id, report_id) if report_id else await service.latest_bigbang(region_id)
        else:
            # 只读找回这次提交。即使另一个窗口已经生成新报告，也不能拿它顶替。
            record = await operations.get(request_id)
            if (record.action, record.region_id, record.state) != ("report", region_id, "committed") or not record.result_id:
                raise NotFoundError("没有这次请求对应的报告")
            report = await service.report(region_id, record.result_id)
        return _report_response(await service.describe_report(report)) if report else None


@router.post("/regions/{region_id}/analysis/bigbang")
async def generate_bigbang(
    region_id: str,
    req: BigBangRequest,
    store: ModelSettingsStore = Depends(get_settings_store),
    service: AnalysisService = Depends(get_analysis_service),
    operations: Operations = Depends(get_operations),
):
    async def work(settle: Settle):
        require_model_version(service.model_version, req.model_version)
        return await service.generate_bigbang(
            region_id, settle, token=req.opportunity, include_study=req.include_study,
            model_current=lambda: store.load_profiles().version == service.model_version,
        )

    async def event_generator():
        yield _progress("snapshot", 20)
        try:
            yield _progress("model", 55)
            report = await operations.run(
                req.request_id, region_id, "report",
                {"opportunity": req.opportunity, "study": req.include_study, "model": req.model_version},
                work, lambda report_id: service.report(region_id, report_id),
            )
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
        "content": {k: v for k, v in view.report.content.items() if k not in ("coverage", "scope", "checks")},
        "sources": [SourceResponse.model_validate(source) for source in view.sources],
        "new_rounds": view.new_rounds,
    })
