"""从已核对过的本地线索发起一次类型判断。请求无法用自带文字替换预览内容。"""

from fastapi import APIRouter, Depends, Request
from pydantic import ConfigDict, Field

from app.deps import get_model_profiles, get_operations, get_relation_client
from tests.legacy_graph.deps import get_semantic_service
from domain.model_profiles import ModelProfiles
from domain.ports import LLMClient, LLMError
from domain.relation_judge import MAX_PAIRS
from domain.semantic import RelationKind
from services.operations import Operations, Settle
from services.relation_judge import Judgment, RelationJudge
from services.semantic_service import SemanticService
from web.errors import http_error
from web.run_task import run_task
from web.schemas.base import ApiModel, KnownId
from web.schemas.relations import ProposalId, RequestId, _Evidences

router = APIRouter()


class AnalyzeRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")
    draft_id: KnownId
    proposal_ids: list[ProposalId] = Field(min_length=1, max_length=MAX_PAIRS)
    model_profile_id: KnownId
    expected_version: int = Field(ge=0, strict=True)
    max_calls: int = Field(ge=1, le=1, strict=True)
    request_id: RequestId


class SuggestionResponse(ApiModel):
    proposal_id: str
    kind: RelationKind
    from_id: str
    to_id: str
    reason: str
    from_condition: str
    to_condition: str
    mechanism: str
    strength: float | None
    evidence: _Evidences


class ItemResponse(ApiModel):
    proposal_id: str
    reason: str
    relations: list[SuggestionResponse]


class AnalyzeResponse(ApiModel):
    draft_id: str
    revision: str
    total: int
    judged: int
    calls: int
    items: list[ItemResponse]


@router.post("/regions/{region_id}/relations/analyze", response_model=AnalyzeResponse)
async def analyze_relations(
    region_id: str, req: AnalyzeRequest, request: Request, semantic: SemanticService = Depends(get_semantic_service),
    profiles: ModelProfiles = Depends(get_model_profiles), client: LLMClient = Depends(get_relation_client),
    operations: Operations = Depends(get_operations),
):
    judge = RelationJudge(semantic, profiles, client)

    async def work(settle: Settle) -> Judgment:
        return await judge.analyze(
            region_id, req.draft_id, req.proposal_ids, req.model_profile_id, req.expected_version, settle,
        )

    async def recall(key: str | None) -> Judgment:
        return await judge.recall(region_id, key)

    try:
        result = await run_task(request, operations.run(
            req.request_id, region_id, "relation_judge", req.model_dump(), work, recall,
        ))
        proofs = await judge.evidence(region_id, result)
    except (ValueError, LLMError) as error:
        raise http_error(error) from None
    items = []
    for item in result.items:
        relations = []
        for label in item.relations:
            proof = proofs[label.proposal_id]
            relations.append(SuggestionResponse(
                proposal_id=label.proposal_id, **vars(label.idea), strength=label.strength,
                evidence={"from": proof.from_evidence, "to": proof.to_evidence},
            ))
        items.append(ItemResponse(proposal_id=item.proposal_id, reason=item.reason, relations=relations))
    return AnalyzeResponse(
        draft_id=result.draft_id, revision=result.revision, total=result.total,
        judged=result.judged, calls=result.calls, items=items,
    )
