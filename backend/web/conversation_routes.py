import json
from contextlib import aclosing

from fastapi import APIRouter, Depends, Query
from sse_starlette.sse import EventSourceResponse

from app.deps import get_context_estimator, get_conversation_service, get_figure_service, get_reference_service
from services.figure_service import FigureService
from services.capsule_references import ReferenceService
from services.context_estimate import ContextEstimator
from services.conversation_service import ConversationEvent, ConversationService
from web.errors import api_errors, stream_error
from web.schemas.talk import ContextTraceResponse, EstimateRequest, EstimateResponse, MessageRequest, MessageResponse

router = APIRouter(prefix="/api/v1")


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


@router.post("/nodes/{node_id}/context/estimate", response_model=EstimateResponse)
async def estimate_context(
    node_id: str, req: EstimateRequest, service: ContextEstimator = Depends(get_context_estimator),
    references: ReferenceService = Depends(get_reference_service),
    figures: FigureService = Depends(get_figure_service),
):
    """这一问会带上什么、约占多少。不调模型，也不写任何东西。"""
    with api_errors():
        selected = req.selection()
        material = await references.material(node_id, req.question, selected, starting=req.starting) if selected else None
        instruction = await figures.prepare(node_id, req.question, req.choice())
        return await service.estimate(node_id, req.question, material, req.starting, req.request_id, instruction, req.study(), req.restrictions())


@router.post("/nodes/{node_id}/messages")
async def send_message(
    node_id: str,
    req: MessageRequest,
    stream: str | None = None,
    service: ConversationService = Depends(get_conversation_service),
):
    with api_errors():
        selection = req.selection()
        choice = req.choice()
        await service.assert_submission_allowed(node_id, req.content, req.request_id, selection, req.model_version, choice,
                                                req.restrictions(), req.study())

    encode = _event_v2 if stream == "v2" else _event_legacy

    async def event_generator():
        try:
            stream_events = service.stream_message(node_id, req.content, req.request_id, selection,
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
