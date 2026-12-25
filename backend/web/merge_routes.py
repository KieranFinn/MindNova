from typing import Awaitable, TypeVar

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request

from app.deps import get_merge_service, get_node_service, get_operations, merge_drafts
from domain.evidence import Evidence
from domain.merge import Section
from domain.ports import LLMError
from services.merge_drafts import MergeDraft
from services.merge_service import MergeService, MergeView
from services.node_service import NodeService
from services.operations import Operations, Settle
from web.errors import http_error
from web.schemas.merging import ExtendRequest, MergePreviewRequest, MergePreviewResponse, MergeRequest, MergeResponse
from web.schemas.structure import NodeResponse

router = APIRouter(prefix="/api/v1")
T = TypeVar("T")


@router.post("/regions/{region_id}/merges/preview", response_model=MergePreviewResponse)
async def preview_merge(
    region_id: str, req: MergePreviewRequest, request: Request,
    service: MergeService = Depends(get_merge_service), operations: Operations = Depends(get_operations),
):
    """在本机摘录不花钱，也就不登记；请模型提炼的，登记之后调用一次。"""
    async def work(settle: Settle) -> MergeDraft:
        made = await service.preview(region_id, req.source_ids, True, merge_drafts)
        await settle(made.id)
        return made

    async def recall(draft_id: str | None) -> MergeDraft:
        return merge_drafts.recall(region_id, draft_id)

    if req.mode == "model":
        draft = await _run(request, operations.run(req.request_id, region_id, "merge_points", {"sources": req.source_ids}, work, recall))
    else:
        draft = await _run(request, service.preview(region_id, req.source_ids, False, merge_drafts))
    quotes = await service.quotes_of(draft)
    return MergePreviewResponse(
        draft_id=draft.id,
        options=[{**option.__dict__, "quotes": quotes[option.id]} for option in draft.options],
        sources=[{"node_id": node_id, "turns_read": read, "turns": turns} for node_id, (read, turns) in draft.turns.items()],
    )


@router.post("/regions/{region_id}/merges/apply", response_model=MergeResponse)
async def apply_merge(
    region_id: str, req: MergeRequest, request: Request,
    service: MergeService = Depends(get_merge_service), operations: Operations = Depends(get_operations),
):
    """这里会调用一次模型。同一个编号再来一次，只把已有的结果还回去，不会再花钱。"""
    async def work(settle: Settle) -> MergeView:
        with merge_drafts.using(region_id, req.draft_id) as draft:
            return await service.apply(draft, req.selected_ids, req.question.strip(), req.id, req.node_id, settle)

    asked = {"node": req.node_id, "draft": req.draft_id, "selected": sorted(req.selected_ids), "question": req.question.strip()}
    return _merge(await _run(request, operations.run(
        req.id, region_id, "merge", asked, work, lambda merge_id: service.get(region_id, merge_id or req.id),
    )))


@router.get("/regions/{region_id}/merges/{merge_id}", response_model=MergeResponse)
async def get_merge(region_id: str, merge_id: str, service: MergeService = Depends(get_merge_service)):
    try:
        return _merge(await service.get(region_id, merge_id))
    except ValueError as error:
        raise http_error(error)


@router.post("/regions/{region_id}/merges/{merge_id}/dissolve", response_model=MergeResponse)
async def dissolve_merge(region_id: str, merge_id: str, service: MergeService = Depends(get_merge_service)):
    try:
        return _merge(await service.dissolve(region_id, merge_id))
    except ValueError as error:
        raise http_error(error)


@router.post("/regions/{region_id}/extensions", response_model=NodeResponse)
async def extend_node(region_id: str, req: ExtendRequest, service: NodeService = Depends(get_node_service)):
    """从一个节点的回答继续，参考另一个节点。不调用模型，也不替人发送。"""
    try:
        target = await service.get_node(req.target_id)
        if target is None or target.region_id != region_id:
            raise HTTPException(404, "节点不存在，可能已被删除")
        return await service.create_child_node(req.target_id, req.title, req.fork_message_id, req.id, reference_id=req.source_id)
    except ValueError as error:
        raise http_error(error)


def _merge(view: MergeView) -> MergeResponse:
    def sections(items: tuple[Section, ...]) -> list[dict[str, object]]:
        return [{"text": item.text, "quotes": _together([view.quotes.get(key, []) for key in item.cites])} for item in items]

    merge = view.merge
    return MergeResponse(
        id=merge.id, region_id=merge.region_id, result_id=merge.result_id, active=merge.active, question=merge.question,
        created_at=merge.created_at, sources=[{"node_id": key, "title": view.titles[key]} for key in merge.source_ids],
        sections=sections(merge.sections), disputes=sections(merge.disputes),
    )


def _together(groups: list[list[Evidence]]) -> list[Evidence]:
    return list(dict.fromkeys(item for group in groups for item in group))


async def _run(request: Request, work: Awaitable[T]) -> T:
    """人不等了就停下，马上断开和模型的连接。已经在存的会存完。"""
    result: list[T] = []
    failure: Exception | None = None
    async with anyio.create_task_group() as group:
        async def watch() -> None:
            while not await request.is_disconnected():
                await anyio.sleep(0.1)
            group.cancel_scope.cancel()

        group.start_soon(watch)
        try:
            result.append(await work)
        except Exception as error:
            failure = error
        group.cancel_scope.cancel()
    if result:
        return result[0]
    if isinstance(failure, (ValueError, LLMError)):
        raise http_error(failure) from failure
    raise failure or HTTPException(409, "已取消")
