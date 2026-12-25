import json
from contextlib import aclosing

from fastapi import APIRouter, Depends
from sse_starlette.sse import EventSourceResponse

from app.deps import get_context_estimator, get_conversation_service
from services.context_estimate import ContextEstimator
from services.conversation_service import ConversationEvent, ConversationService
from web.errors import http_error, stream_error
from web.schemas.talk import ContextTraceResponse, EstimateRequest, EstimateResponse, MessageRequest, MessageResponse

router = APIRouter(prefix="/api/v1")


@router.get("/nodes/{node_id}/messages", response_model=list[MessageResponse])
async def list_messages(node_id: str, service: ConversationService = Depends(get_conversation_service)):
    try:
        return await service.get_messages(node_id)
    except ValueError as error:
        raise http_error(error)


@router.get("/nodes/{node_id}/requests/{request_id}", response_model=list[MessageResponse])
async def get_request(
    node_id: str,
    request_id: str,
    service: ConversationService = Depends(get_conversation_service),
):
    try:
        return await service.get_request(node_id, request_id)
    except ValueError as error:
        raise http_error(error)


@router.post("/nodes/{node_id}/context/estimate", response_model=EstimateResponse)
async def estimate_context(node_id: str, req: EstimateRequest, service: ContextEstimator = Depends(get_context_estimator)):
    """这一问会带上什么、约占多少。不调模型，也不写任何东西。"""
    try:
        return await service.estimate(node_id, req.question)
    except ValueError as error:
        raise http_error(error)


@router.post("/nodes/{node_id}/messages")
async def send_message(
    node_id: str,
    req: MessageRequest,
    stream: str | None = None,
    service: ConversationService = Depends(get_conversation_service),
):
    try:
        await service.assert_submission_allowed(node_id, req.content)
    except ValueError as error:
        raise http_error(error)

    encode = _event_v2 if stream == "v2" else _event_legacy

    async def event_generator():
        try:
            async with aclosing(service.stream_message(node_id, req.content, req.request_id)) as events:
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
