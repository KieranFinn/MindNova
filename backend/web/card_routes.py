from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import Field

from app.deps_study import get_card_editor
from services.card_editor import CardEditor
from services.knowledge_units import KnowledgeUnits
from web.errors import api_errors
from web.schemas.base import ApiModel, KnownId, UtcTime

router = APIRouter(prefix="/api/v1")


class Proposal(ApiModel):
    id: str
    message_id: str
    content: str
    kind: str
    source_revision: str
    operation: str
    reason: str
    target_id: str | None
    target_version: int | None


class Decision(ApiModel):
    accept: bool = Field(strict=True)


class Edit(ApiModel):
    version: int = Field(ge=1, strict=True)
    content: str | None = Field(None, max_length=3000, strict=True)
    locked: bool | None = Field(None, strict=True)
    restore: int | None = Field(None, ge=1, strict=True)


class Edition(ApiModel):
    version: int
    content: str
    locked: bool
    created_at: UtcTime
    origin: str


@router.get("/nodes/{node_id}/knowledge/proposals", response_model=list[Proposal])
async def candidates(node_id: str, editor: CardEditor = Depends(get_card_editor)):
    with api_errors():
        return await editor.pending(node_id)


@router.post("/nodes/{node_id}/knowledge/proposals/{proposal_id}")
async def decide(node_id: str, proposal_id: str, req: Decision, editor: CardEditor = Depends(get_card_editor)):
    with api_errors():
        await editor.decide(node_id, proposal_id, req.accept)
        return {"ok": True}


@router.get("/nodes/{node_id}/knowledge/{card_id}/editions", response_model=list[Edition])
async def editions(node_id: str, card_id: str, editor: CardEditor = Depends(get_card_editor)):
    with api_errors():
        return await editor.editions(node_id, card_id)


@router.post("/nodes/{node_id}/knowledge/{card_id}/editions")
async def revise(node_id: str, card_id: str, req: Edit, editor: CardEditor = Depends(get_card_editor)):
    with api_errors():
        await editor.revise(node_id, card_id, req.version, req.content, req.locked, req.restore)
        return {"ok": True}


class UnitConnection(ApiModel):
    region_id: KnownId
    version: int = Field(ge=1,strict=True)
    target_id: KnownId
    target_version: int = Field(ge=1,strict=True)
    type: Literal["supports","contrasts","depends","example","boundary","shared"]
    remove: bool = Field(False,strict=True)


@router.get("/nodes/{node_id}/knowledge/units")
async def knowledge_units(node_id: str,region_id: str = Query(alias="regionId",min_length=1,max_length=64),
                          editor: CardEditor = Depends(get_card_editor)):
    with api_errors():
        return await KnowledgeUnits(editor).read(node_id,region_id)


@router.post("/nodes/{node_id}/knowledge/units/{unit_id}/relations")
async def knowledge_relation(node_id: str,unit_id: str,req: UnitConnection,
                             editor: CardEditor = Depends(get_card_editor)):
    with api_errors():
        await KnowledgeUnits(editor).connect(node_id,req.region_id,unit_id,req.version,
                                             req.target_id,req.target_version,req.type,req.remove)
        return {"ok":True}
