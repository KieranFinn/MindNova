"""先列出本地候选和将要用的原文。生成由用户点击触发，全程不执行模型给出的代码。"""

from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, Request, Response
from pydantic import ConfigDict, Field

from app.deps import get_diagram_client, get_diagram_service, get_model_profiles, get_operations
from domain.diagrams import MAX_MESSAGES, MAX_SOURCE, DiagramKind
from domain.model_profiles import ModelProfiles
from domain.ports import LLMClient
from services.diagram_service import DiagramService, DiagramView
from services.operations import Operations, Settle
from web.errors import http_error
from web.run_task import run_task
from web.schemas.base import UUID_TEXT, ApiModel, KnownId, UtcTime

router = APIRouter(prefix="/api/v1")
_DIAGRAMS = "/nodes/{node_id}/diagrams"


class Selection(ApiModel):
    model_config = ConfigDict(extra="forbid")
    message_id: KnownId
    text: str = Field(min_length=1, max_length=MAX_SOURCE)


class PreviewRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")
    message_ids: list[KnownId] | None = Field(None, min_length=1, max_length=MAX_MESSAGES)
    selection: Selection | None = None
    diagram_id: KnownId | None = None


class GenerateRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")
    draft_id: KnownId
    candidate_id: KnownId
    type: DiagramKind
    mode: Literal["local", "model"]
    request_id: str = Field(pattern=UUID_TEXT)


class DiagramResponse(ApiModel):
    id: str
    node_id: str
    created_at: UtcTime
    spec: dict
    layout: dict | None
    sources: list[dict]


def _shown(view: DiagramView) -> DiagramResponse:
    return DiagramResponse(**vars(view.diagram), layout=view.layout, sources=view.sources)


@router.post(_DIAGRAMS + "/preview")
async def preview_diagram(
    node_id: str, req: PreviewRequest, service: DiagramService = Depends(get_diagram_service),
    profiles: ModelProfiles = Depends(get_model_profiles),
):
    chosen = req.selection
    try:
        preview = await service.preview(
            node_id, profiles, req.message_ids, (chosen.message_id, chosen.text) if chosen else None, req.diagram_id,
        )
    except ValueError as error:
        raise http_error(error)
    model = preview.profile
    items = []
    for entry in preview.candidates:
        sources = []
        for ref in entry.refs:
            item = preview.sources[ref.message_id]
            sources.append({
                "messageId": ref.message_id, "seq": item.seq, "role": item.role,
                "text": item.text, "truncated": item.truncated,
            })
        items.append({
            "id": entry.id, "title": entry.title, "type": entry.type, "description": entry.description,
            "messageIds": [ref.message_id for ref in entry.refs], "sources": sources,
        })
    return {
        "draftId": preview.draft_id, "items": items,
        "model": {
            "name": model.name, "model": model.settings.model if preview.available else "",
            "remote": preview.available and not model.settings.is_local,
            "available": preview.available, "maxCalls": 1 if preview.available else 0,
        },
    }


@router.post(_DIAGRAMS, response_model=DiagramResponse)
async def generate_diagram(
    node_id: str, req: GenerateRequest, request: Request, service: DiagramService = Depends(get_diagram_service),
    profiles: ModelProfiles = Depends(get_model_profiles), model: LLMClient = Depends(get_diagram_client),
    operations: Operations = Depends(get_operations),
):
    try:
        node = await service.node(node_id)
    except ValueError as error:
        raise http_error(error)
    use_model = req.mode == "model"

    async def work(settle: Settle) -> DiagramView:
        view = await service.generate(node_id, node.region_id, req.draft_id, req.candidate_id, req.type,
                                      profiles, model if use_model else None)
        await settle(view.diagram.id)
        return view

    async def recall(key: str | None) -> DiagramView:
        return await service.recall(node_id, key or "")

    run = operations.run if use_model else operations.local
    inputs = {"nodeId": node_id, **req.model_dump()}
    pending = run(req.request_id, node.region_id, "diagram", inputs, work, recall)
    return _shown(await run_task(request, pending, model_errors=True))


@router.get(_DIAGRAMS, response_model=list[DiagramResponse])
async def saved_diagrams(node_id: str, service: DiagramService = Depends(get_diagram_service)):
    try:
        return [_shown(item) for item in await service.list(node_id)]
    except ValueError as error:
        raise http_error(error)


@router.get(_DIAGRAMS + "/{diagram_id}", response_model=DiagramResponse)
async def recall_diagram(node_id: str, diagram_id: str, service: DiagramService = Depends(get_diagram_service)):
    try:
        return _shown(await service.recall(node_id, diagram_id))
    except ValueError as error:
        raise http_error(error)


@router.get("/diagrams/{diagram_id}/export", response_class=Response)
async def export_diagram(diagram_id: str, service: DiagramService = Depends(get_diagram_service)):
    try:
        name, html = await service.export(diagram_id)
    except ValueError as error:
        raise http_error(error)
    return Response(html, media_type="text/html; charset=utf-8", headers={
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
    })
