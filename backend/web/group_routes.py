"""候选只在内存里。命名须另行确认且至多调一次，采纳只写视图。"""
from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import Field

from app.deps import get_discovery_service, get_graph_views, get_model_profiles, get_relation_client
from domain.model_profiles import ModelProfiles
from domain.ports import LLMClient, LLMError
from services.discovery_service import DiscoveryService
from services.drafts import Drafts
from services.graph_views import GraphViews
from services.grouping import GroupDraft, Grouping, Method
from web.errors import http_error
from web.schemas.base import KnownId, UUID_TEXT
from web.view_routes import Ledger, Mutation, Strict, _store

router = APIRouter(prefix="/api/v1/regions/{region_id}/groups")
drafts: Drafts[GroupDraft] = Drafts()


def get_grouping(
    views: GraphViews = Depends(get_graph_views), discovery: DiscoveryService = Depends(get_discovery_service),
) -> Grouping:
    return Grouping(views, discovery, drafts)


Service = Annotated[Grouping, Depends(get_grouping)]
Models = Annotated[ModelProfiles, Depends(get_model_profiles)]


class Preview(Strict):
    node_ids: list[KnownId] | None = Field(None, min_length=2, max_length=160)
    method: Method = "terms"
    threshold: float = Field(ge=0, le=1)
    depth: int = Field(3, ge=1, le=8, strict=True)


Members = dict[KnownId, Annotated[list[KnownId], Field(min_length=2, max_length=160)]]


class Naming(Strict):
    members: Members = Field(default_factory=dict, max_length=6)
    draft_id: KnownId
    proposal_ids: list[KnownId] = Field(min_length=1, max_length=6)
    request_id: str = Field(pattern=UUID_TEXT)
    model_profile_id: KnownId
    expected_version: int = Field(ge=0, strict=True)
    max_calls: int = Field(ge=1, le=1, strict=True)


class Apply(Mutation):
    members: Members = Field(default_factory=dict, max_length=159)
    draft_id: KnownId
    names: dict[KnownId, str] = Field(min_length=1, max_length=159)


def show(draft: GroupDraft, profiles: ModelProfiles):
    profile = profiles.find(draft.profile_id)
    model = None
    if profile and draft.profile_version == profiles.version:
        settings = profile.settings
        model = {
            "id": profile.id, "name": profile.name, "model": settings.model, "version": profiles.version,
            "available": settings.ready and settings.provider != "fake" and "structured" in profile.capabilities,
            "remote": settings.provider != "fake" and not settings.is_local, "maxCalls": 1,
        }
    needed = {leaf for item in draft.proposals for leaf in item.leaves}
    return {
        "draftId": draft.id, "version": draft.version, "revision": draft.revision, "method": draft.method,
        "trees": {k: v for k, v in draft.trees.items() if k in needed},
        "items": [asdict(item) for item in draft.proposals], "note": draft.note, "missing": draft.missing,
        "model": model, "sources": {k: {"messageId": v.message_id, "text": v.text}
                                   for k, v in draft.sources.items() if k in needed},
    }


@router.post("/preview")
async def preview(region_id: str, body: Preview, service: Service, profiles: Models):
    try:
        draft = await service.preview(region_id, body.node_ids, body.method, body.threshold, body.depth, profiles)
        return show(draft, profiles)
    except (ValueError, LLMError) as error:
        raise http_error(error) from error


@router.post("/name")
async def name(
    region_id: str, body: Naming, service: Service, profiles: Models, operations: Ledger,
    client: LLMClient = Depends(get_relation_client),
):
    async def work(settle):
        draft = await service.name(
            region_id, body.draft_id, body.proposal_ids, body.model_profile_id, body.expected_version, profiles, client,
            operations.unit_of_work, body.members,
        )
        await settle(draft.id)
        return show(draft, profiles)

    async def recall(result_id):
        return show(drafts.recall(region_id, result_id), profiles)

    try:
        return await operations.run(body.request_id, region_id, "group_name", body.model_dump(), work, recall)
    except (ValueError, LLMError) as error:
        raise http_error(error) from error


@router.post("/apply")
async def apply(region_id: str, body: Apply, service: Service, operations: Ledger):
    return await _store(
        region_id, "hierarchy", body, service.views, operations, "group",
        lambda: service.apply(region_id, body.draft_id, body.expected_version, body.names, body.members),
    )
