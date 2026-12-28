"""应用自用的研究资料管理界面。外部客户端只能使用单独的受限接入层。"""
import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from app.deps_study import get_research, get_sync_owner
from domain.mtl import Invalid, MAX_REQUEST, decode
from services.research_service import ResearchService


def local_research(request: Request) -> bool:
    state = request.app.state
    return getattr(state, "research_owner", False) or getattr(state, "research_files", False)


def _owner(request: Request, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    if not local_research(request):
        raise HTTPException(404, "此实例未启用本机研究管理。")


def _connections(request: Request):
    if not getattr(request.app.state, "research_owner", False):
        raise HTTPException(404, "此实例未启用外部连接。")


router = APIRouter(prefix="/api/v1/research", dependencies=[Depends(_owner)])


async def read_document(request: Request, limit: int, oversize: str, parse):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > limit:
            raise HTTPException(413, oversize)
        raw.extend(chunk)
    try:
        return await asyncio.to_thread(parse, bytes(raw))
    except Invalid as error:
        raise HTTPException(422, str(error))


async def _body(request: Request):
    return await read_document(request, MAX_REQUEST, "本次接入材料过大。", decode)


async def _handle(job):
    try:
        return await job
    except Invalid as error:
        status = {"unavailable": 404, "conflict": 409, "busy": 503, "offline": 503,
                  "denied": 403, "unauthorized": 403, "expired": 403}.get(error.code, 422)
        raise HTTPException(status, {"code": error.code, "message": str(error)})
    except ValueError:
        raise HTTPException(422, "请核对研究查询条件。")


@router.get("")
async def listing(request: Request, service: ResearchService = Depends(get_research)):
    result = await _handle(service.overview())
    return {**result, "online": getattr(request.app.state, "research_online", False)}


@router.get("/{stream_id}")
async def detail(stream_id: str, at: str | None = Query(None, max_length=96),
                 service: ResearchService = Depends(get_research)):
    return await _handle(service.detail(stream_id, at))


@router.post("/preview")
async def preview(body=Depends(_body), service: ResearchService = Depends(get_research)):
    return await _handle(service.preview(body))


@router.post("/apply")
async def apply(body=Depends(_body), service: ResearchService = Depends(get_research)):
    return await _handle(service.apply(body))


@router.post("/{stream_id}/resolve")
async def context(stream_id: str, body=Depends(_body), service: ResearchService = Depends(get_research)):
    return await _handle(service.context(stream_id, body))


@router.post("/{stream_id}/withdraw")
async def withdraw(stream_id: str, body=Depends(_body), owner=Depends(get_sync_owner)):
    return await _handle(owner.withdraw(stream_id, body))


@router.post("/{stream_id}/connect", dependencies=[Depends(_connections)])
async def connect(stream_id: str, body=Depends(_body), service: ResearchService = Depends(get_research)):
    return await _handle(service.connect(stream_id, body))


@router.post("/connections/{connection_id}", dependencies=[Depends(_connections)])
async def control(connection_id: str, body=Depends(_body), owner=Depends(get_sync_owner)):
    return await _handle(owner.control(connection_id, body))


@router.get("/{stream_id}/sync", dependencies=[Depends(_connections)])
async def bindings(stream_id: str, owner=Depends(get_sync_owner)):
    return await _handle(owner.listing(stream_id))


@router.post("/{stream_id}/sync", dependencies=[Depends(_connections)])
async def sync_control(stream_id: str, request: Request, body=Depends(_body), owner=Depends(get_sync_owner)):
    online = getattr(request.app.state, "research_online", False)
    return await _handle(owner.change(stream_id, body, online))
