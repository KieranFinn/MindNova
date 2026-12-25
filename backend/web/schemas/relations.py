"""寻找联系。"""

from typing import Literal

from pydantic import Field

from web.schemas.base import ApiModel


class RelationPreviewRequest(ApiModel):
    # 不给就看整个区域
    focus_id: str | None = Field(None, min_length=1, max_length=64)
    mode: Literal["local"] = "local"
    limit: int | None = Field(None, ge=1, le=50)


class EvidenceResponse(ApiModel):
    node_id: str
    message_id: str
    seq: int
    role: str
    start: int
    end: int
    revision: str
    quote: str


class _Evidences(ApiModel):
    from_: list[EvidenceResponse] = Field(alias="from")
    to: list[EvidenceResponse]


class ProposalResponse(ApiModel):
    id: str
    from_id: str
    to_id: str
    kind: str
    method: str
    rank_score: float
    words: list[str]
    reason: str
    evidence: _Evidences


class _Coverage(ApiModel):
    eligible: int
    skipped: int
    complete: bool
    unconfirmed: int
    unanswered: int
    left_out_questions: int
    connected: int


class RelationPreviewResponse(ApiModel):
    revision: str
    coverage: _Coverage
    total: int
    items: list[ProposalResponse]
