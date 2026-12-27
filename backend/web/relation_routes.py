import asyncio
import threading
from typing import Awaitable, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app.deps import get_discovery_service, get_operations, get_relation_service, get_semantic_service
from domain.semantic import RelationKind, RelationStatus
from domain.relation_search import Stopped
from services.discovery_service import DiscoveryService
from services.operations import Operations, Settle
from services.relation_service import Proposal, RelationService
from services.semantic_service import SemanticService, Shown
from web.errors import http_error
from web.relation_judgments import router as judgments
from web.schemas.base import UUID_TEXT
from web.schemas.relations import (
    DismissRequest, EvidencePair, ModifyRequest, RelationPreviewRequest, RelationPreviewResponse, RelationResponse, SaveRequest,
)

router = APIRouter(prefix="/api/v1")
router.include_router(judgments)
_RELATIONS = "/regions/{region_id}/relations"
T = TypeVar("T")


@router.post(_RELATIONS + "/preview", response_model=RelationPreviewResponse, response_model_exclude_none=True)
async def preview_relations(
    region_id: str, req: RelationPreviewRequest, request: Request, service: RelationService = Depends(get_relation_service),
    semantic: SemanticService = Depends(get_semantic_service),
    discovery: DiscoveryService = Depends(get_discovery_service),
):
    stopped = threading.Event()
    watching = asyncio.create_task(_until_hung_up(request, stopped))
    try:
        note = None
        if req.mode == "semantic" and not req.other_id:
            if req.from_message_id or req.to_message_id:
                raise ValueError("选择原话前，请先选定两个节点")
            preview, note = await discovery.preview(region_id, req.focus_id, req.template, req.limit, req.offset, stopped)
        else:
            preview = await service.preview(
                region_id, req.focus_id, req.limit, stopped, other_id=req.other_id,
                from_message_id=req.from_message_id, to_message_id=req.to_message_id, offset=req.offset,
                from_span=req.from_span.bounds() if req.from_span else None,
                to_span=req.to_span.bounds() if req.to_span else None,
            )
        draft_id = semantic.remember(region_id, preview)
    except Stopped:
        raise HTTPException(409, "已取消")
    except ValueError as error:
        raise http_error(error)
    finally:
        stopped.set()
        watching.cancel()
    return RelationPreviewResponse(
        draft_id=draft_id,
        revision=preview.revision,
        total=preview.total,
        note=note,
        coverage={
            "eligible": preview.eligible, "skipped": preview.unconfirmed + preview.unanswered, "complete": True,
            "unconfirmed": preview.unconfirmed, "unanswered": preview.unanswered,
            "left_out_questions": preview.left_out_questions, "connected": preview.connected,
        },
        items=[_item(item) for item in preview.items],
    )


def _item(item: Proposal) -> dict[str, object]:
    return {**item.__dict__, "evidence": {"from": item.from_evidence, "to": item.to_evidence}}


async def _until_hung_up(request: Request, stopped: threading.Event) -> None:
    """人关掉预览、切走了，就不用再算。"""
    while not await request.is_disconnected():
        await asyncio.sleep(0.1)
    stopped.set()


async def _result(work: Awaitable[T]) -> T:
    try:
        return await work
    except ValueError as error:
        raise http_error(error) from error


@router.get(_RELATIONS + "/dismissals", response_model=list[EvidencePair])
async def ignored_relations(region_id: str, service: SemanticService = Depends(get_semantic_service)):
    rows = await _result(service.dismissals(region_id))
    return [EvidencePair(**vars(hidden), evidence=proof) for hidden, proof in rows]


@router.post(_RELATIONS + "/dismissals")
async def ignore_relation(
    region_id: str, req: DismissRequest, service: SemanticService = Depends(get_semantic_service),
    operations: Operations = Depends(get_operations),
):
    async def work(settle: Settle) -> str:
        key = await service.dismiss(region_id, req.draft_id, req.proposal_id)
        await settle(key)
        return key

    async def recall(key: str | None) -> str:
        return key or ""

    key = await _result(operations.local(req.request_id, region_id, "relation_dismiss", req.model_dump(), work, recall))
    return {"dismissalId": key}


async def _removed(_: str | None) -> dict[str, str]:
    return {"status": "ok"}


@router.delete(_RELATIONS + "/dismissals/{dismissal_id}")
async def restore_relation(
    region_id: str, dismissal_id: str, request_id: str = Query(alias="requestId", pattern=UUID_TEXT),
    service: SemanticService = Depends(get_semantic_service), operations: Operations = Depends(get_operations),
):
    async def work(settle: Settle) -> dict[str, str]:
        await service.restore(region_id, dismissal_id)
        await settle(dismissal_id)
        return await _removed(dismissal_id)

    return await _result(operations.local(request_id, region_id, "relation_restore", {"id": dismissal_id}, work, _removed))


def _response(item: Shown) -> RelationResponse:
    return RelationResponse(**vars(item.relation), evidence=item.evidence)


@router.get(_RELATIONS, response_model=list[RelationResponse])
async def list_relations(
    region_id: str, node_id: str | None = Query(None, alias="nodeId"),
    kind: RelationKind | None = None, status: RelationStatus | None = None,
    service: SemanticService = Depends(get_semantic_service),
):
    rows = await _result(service.shown(region_id))
    return [_response(item) for item in rows
            if (not node_id or node_id in (item.relation.from_id, item.relation.to_id))
            and (not kind or item.relation.kind == kind) and (not status or item.relation.status == status)]


async def _save(
    region_id: str, req: SaveRequest | ModifyRequest, service: SemanticService, operations: Operations,
    relation_id: str | None = None,
) -> RelationResponse:
    async def work(settle: Settle) -> Shown:
        saved = await service.save(
            region_id, req.interpretation(), req.draft_id, req.proposal_id, key=relation_id,
            expected=req.expected_version if isinstance(req, ModifyRequest) else None,
        )
        await settle(saved.relation.id)
        return saved

    async def recall(key: str | None) -> Shown:
        return await service.get(region_id, key or "")

    inputs = {**req.model_dump(), "id": relation_id}
    return _response(await _result(operations.local(req.request_id, region_id, "relation_save", inputs, work, recall)))


@router.post(_RELATIONS, response_model=RelationResponse)
async def save_relation(
    region_id: str, req: SaveRequest, service: SemanticService = Depends(get_semantic_service),
    operations: Operations = Depends(get_operations),
):
    return await _save(region_id, req, service, operations)


@router.patch(_RELATIONS + "/{relation_id}", response_model=RelationResponse)
async def modify_relation(
    region_id: str, relation_id: str, req: ModifyRequest, service: SemanticService = Depends(get_semantic_service),
    operations: Operations = Depends(get_operations),
):
    return await _save(region_id, req, service, operations, relation_id)


@router.delete(_RELATIONS + "/{relation_id}")
async def remove_relation(
    region_id: str, relation_id: str,
    expected: int = Query(alias="expectedVersion", ge=1), request_id: str = Query(alias="requestId", pattern=UUID_TEXT),
    service: SemanticService = Depends(get_semantic_service), operations: Operations = Depends(get_operations),
):
    async def work(settle: Settle) -> dict[str, str]:
        await service.remove(region_id, relation_id, expected)
        await settle(relation_id)
        return await _removed(relation_id)

    inputs = {"id": relation_id, "version": expected}
    return await _result(operations.local(request_id, region_id, "relation_remove", inputs, work, _removed))
