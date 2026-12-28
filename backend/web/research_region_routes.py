"""仅应用本机所有者可投影、按节点读原文。外部研究连接没有这些入口。"""
from fastapi import APIRouter, Depends, Request

from app.deps_study import get_research_regions
from domain.research_region import MAX_BYTES, decode_projection
from services.research_region import ResearchRegions
from web.research_routes import _handle, _owner, read_document

router = APIRouter(prefix="/api/v1/research", dependencies=[Depends(_owner)])


async def _projection(request: Request):
    return await read_document(request, MAX_BYTES, "研究区域材料最多 4 MiB。", decode_projection)


@router.post("/{stream_id}/region")
async def create(stream_id: str, body=Depends(_projection), service: ResearchRegions = Depends(get_research_regions)):
    return await _handle(service.create(stream_id, body))


@router.get("/regions/{region_id}/nodes/{node_id}")
async def read(region_id: str, node_id: str, service: ResearchRegions = Depends(get_research_regions)):
    return await _handle(service.read(region_id, node_id))
