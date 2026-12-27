"""寻找联系。"""

from typing import Annotated, Literal

from pydantic import ConfigDict, Field, model_validator
from domain.matching import Template

from domain.semantic import Interpretation, RelationKind, RelationStatus
from web.schemas.base import UUID_TEXT, ApiModel, KnownId, UtcTime


class EvidenceSpan(ApiModel):
    model_config = ConfigDict(extra="forbid")
    start: int = Field(ge=0, strict=True)
    end: int = Field(ge=1, strict=True)
    revision: str = Field(pattern=r"^[a-f0-9]{16}$")

    def bounds(self) -> tuple[int, int, str]:
        return self.start, self.end, self.revision


class RelationPreviewRequest(ApiModel):
    # 不给就看整个区域
    focus_id: str | None = Field(None, min_length=1, max_length=64)
    other_id: KnownId | None = None
    from_message_id: KnownId | None = None
    to_message_id: KnownId | None = None
    from_span: EvidenceSpan | None = None
    to_span: EvidenceSpan | None = None
    offset: int = Field(0, ge=0, le=100_000)
    mode: Literal["local", "semantic"] = "local"
    template: Template = "general"
    score_version: Literal["terms-v1", "dimensions-v1"] | None = None
    limit: int | None = Field(None, ge=1, le=50)

    @model_validator(mode="after")
    def match_method(self):
        if (self.from_span and not self.from_message_id) or (self.to_span and not self.to_message_id):
            raise ValueError("请选择片段所在的消息")
        if self.score_version and self.score_version != ("terms-v1" if self.mode == "local" else "dimensions-v1"):
            raise ValueError("请为这次查找选择对应的算法版本")
        return self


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
    score_version: str | None = None
    dimensions: dict[str, float | None] | None = None
    coverage_weight: float | None = None
    topic_weight: float | None = None
    s: float | None = None
    s_topic: float | None = None
    x: float | None = None
    channels: list[str] | None = None
    missing: dict[str, str] | None = None
    sources: dict[str, _Evidences] | None = None


class _Coverage(ApiModel):
    eligible: int
    skipped: int
    complete: bool
    unconfirmed: int
    unanswered: int
    left_out_questions: int
    connected: int


class RelationPreviewResponse(ApiModel):
    draft_id: str
    revision: str
    coverage: _Coverage
    total: int
    items: list[ProposalResponse]
    note: str | None = None


RequestId = Annotated[str, Field(pattern=UUID_TEXT)]
ProposalId = Annotated[str, Field(min_length=1, max_length=160)]


class DismissRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")
    draft_id: KnownId
    proposal_id: ProposalId
    request_id: RequestId


class RelationFields(ApiModel):
    model_config = ConfigDict(extra="forbid")
    kind: RelationKind
    from_id: KnownId
    to_id: KnownId
    reason: str = Field(min_length=1, max_length=500)
    from_condition: str = Field("", max_length=240)
    to_condition: str = Field("", max_length=240)
    mechanism: str = Field("", max_length=500)
    request_id: RequestId

    def interpretation(self) -> Interpretation:
        return Interpretation(self.from_id, self.to_id, self.kind, self.reason,
                              self.from_condition, self.to_condition, self.mechanism)


class SaveRequest(RelationFields):
    draft_id: KnownId
    proposal_id: ProposalId


class ModifyRequest(RelationFields):
    expected_version: int = Field(ge=1)
    draft_id: KnownId | None = None
    proposal_id: ProposalId | None = None


class EvidencePair(ApiModel):
    id: str
    from_id: str
    to_id: str
    created_at: UtcTime
    evidence: _Evidences


class RelationResponse(EvidencePair):
    region_id: str
    kind: RelationKind
    reason: str
    from_condition: str
    to_condition: str
    mechanism: str
    method: str
    version: int
    status: RelationStatus
