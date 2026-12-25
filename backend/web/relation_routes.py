import asyncio
import threading

from fastapi import APIRouter, Depends, HTTPException, Request

from app.deps import get_relation_service
from domain.relation_search import Stopped
from services.relation_service import Proposal, RelationService
from web.errors import http_error
from web.schemas.relations import RelationPreviewRequest, RelationPreviewResponse

router = APIRouter(prefix="/api/v1")


@router.post("/regions/{region_id}/relations/preview", response_model=RelationPreviewResponse)
async def preview_relations(
    region_id: str, req: RelationPreviewRequest, request: Request, service: RelationService = Depends(get_relation_service),
):
    stopped = threading.Event()
    watching = asyncio.create_task(_until_hung_up(request, stopped))
    try:
        preview = await service.preview(region_id, req.focus_id, req.limit, stopped)
    except Stopped:
        raise HTTPException(409, "已取消")
    except ValueError as error:
        raise http_error(error)
    finally:
        watching.cancel()
    return RelationPreviewResponse(
        revision=preview.revision,
        total=preview.total,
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
