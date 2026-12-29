import json
from contextlib import aclosing

from fastapi import APIRouter, Depends, Query
from sse_starlette.sse import EventSourceResponse

from app.deps import get_context_estimator, get_conversation_service, get_figure_service, get_history_service
from app.deps_study import get_node_reviews
from services.history_service import HistoryService
from services.figure_service import FigureService
from services.context_estimate import ContextEstimator
from services.context_receipt import read_receipt
from services.conversation_service import ConversationEvent, ConversationService
from web.errors import api_errors, stream_error
from web.schemas.talk import ContextTraceResponse, EstimateRequest, EstimateResponse, MessageRequest, MessageResponse, ReceiptResponse
from web.schemas.talk import SearchMessages, SearchResults

router = APIRouter(prefix="/api/v1")


@router.post("/search/messages", response_model=SearchResults)
async def search_messages(req: SearchMessages, history: HistoryService = Depends(get_history_service)):
    """查询文字放在请求体内，不进入网址、访问记录和模型请求。"""
    with api_errors():
        items, more = await history.search(req.query, req.node_id, req.region_id, req.offset, req.limit)
        return {"items": items, "more": more}


@router.get("/nodes/{node_id}/messages", response_model=list[MessageResponse])
async def list_messages(
    node_id: str, region_id: str | None = Query(None, alias="regionId", max_length=64),
    service: ConversationService = Depends(get_conversation_service),
):
    with api_errors():
        return await service.get_messages(node_id, region_id)


@router.get("/nodes/{node_id}/requests/{request_id}", response_model=list[MessageResponse])
async def get_request(
    node_id: str,
    request_id: str,
    service: ConversationService = Depends(get_conversation_service),
):
    with api_errors():
        return await service.get_request(node_id, request_id)


@router.get("/nodes/{node_id}/messages/{message_id}/context", response_model=ReceiptResponse)
async def receipt_context(node_id: str, message_id: str, service: ContextEstimator = Depends(get_context_estimator)):
    """只读核对已提交的小票。不接受客户端提供的来源编号或正文。"""
    with api_errors():
        return await read_receipt(service.contexts, node_id, message_id)


@router.post("/nodes/{node_id}/context/estimate", response_model=EstimateResponse)
async def estimate_context(
    node_id: str, req: EstimateRequest, service: ContextEstimator = Depends(get_context_estimator),
    figures: FigureService = Depends(get_figure_service),
):
    """这一问会带上什么、约占多少。不调模型，也不写任何东西。"""
    with api_errors():
        instruction = await figures.prepare(node_id, req.question, req.choice())
        return await service.estimate(node_id, req.question, req.request_id, instruction, req.study(), req.restrictions(),
                                      include_preview=req.include_preview)


@router.post("/nodes/{node_id}/messages")
async def send_message(
    node_id: str,
    req: MessageRequest,
    stream: str | None = None,
    review=Depends(get_node_reviews),
    service: ConversationService = Depends(get_conversation_service),
):
    with api_errors():
        choice = req.choice()
        await service.assert_submission_allowed(node_id, req.content, req.request_id, req.model_version, choice,
                                                req.restrictions(), req.study())

    if req.node_review is not None:
        review(service, req.model_version, req.node_review.model_dump())
    encode = _event_v2 if stream == "v2" else _event_legacy

    async def event_generator():
        try:
            stream_events = service.stream_message(node_id, req.content, req.request_id,
                                                   req.model_version, choice, req.study(), req.inspiration_token, req.restrictions())
            async with aclosing(stream_events) as events:
                async for event in events:
                    yield encode(event)
        except Exception as error:
            payload = stream_error(error, "generation_failed")
            if stream == "v2":
                yield {"event": "error", "data": json.dumps(payload, ensure_ascii=False)}
            else:
                yield {"data": f"[ERROR] {payload['code']}"}

    return EventSourceResponse(event_generator())


def _event_v2(event: ConversationEvent) -> dict[str, str]:
    payload: dict[str, object] = {"request_id": event.request_id}
    if event.kind == "delta":
        payload["text"] = event.text
    else:
        payload["message_id"] = event.message_id
        if event.context:
            trace = ContextTraceResponse.model_validate(event.context)
            payload["context"] = trace.model_dump(by_alias=True)
    return {"event": event.kind, "data": json.dumps(payload, ensure_ascii=False)}


def _event_legacy(event: ConversationEvent) -> dict[str, str]:
    return {"data": event.text if event.kind == "delta" else "[DONE]"}
