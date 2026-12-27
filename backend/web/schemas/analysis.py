"""追问建议、知识卡和区域报告。"""

from typing import Any

from pydantic import Field

from web.schemas.base import ApiModel, PaidRequest, UtcTime


class ModelRequest(PaidRequest):
    model_version: int | None = Field(None, ge=0, strict=True)


class AnalysisRequest(ModelRequest):
    message_id: str


class FollowUpsResponse(ApiModel):
    questions: list[str]


class KnowledgeResponse(ApiModel):
    id: str
    region_id: str
    node_id: str
    source_message_id: str
    content: str
    created_at: UtcTime
    score: float | None = None
    matched_keywords: list[str] = Field(default_factory=list)


class SourceResponse(ApiModel):
    message_id: str
    node_id: str
    node_title: str
    seq: int
    role: str


class ReportResponse(ApiModel):
    id: str
    region_id: str
    content: dict[str, Any]
    stale: bool
    created_at: UtcTime
    sources: list[SourceResponse] = Field(default_factory=list)
    new_rounds: int = 0
