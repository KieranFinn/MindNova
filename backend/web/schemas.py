from datetime import datetime, timezone
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer
from pydantic.alias_generators import to_camel

from domain.update import UpdateStage


def _utc_text(value: datetime) -> str:
    """SQLite 读回来的时间没有时区，直接给浏览器会被当成本地时间，差出几个小时。"""
    aware = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return aware.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


UtcTime = Annotated[datetime, PlainSerializer(_utc_text, return_type=str)]


class _ApiModel(BaseModel):
    model_config = ConfigDict(from_attributes=True, alias_generator=to_camel, populate_by_name=True)


# 界面点下去就先画出来，后台再建，所以编号由界面起。只收标准写法的 UUID；不给就由后台起
UUID_TEXT = r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"
NewId = Annotated[str | None, Field(pattern=UUID_TEXT)]


class CreateRegionRequest(_ApiModel):
    id: NewId = None
    root_node_id: NewId = None
    name: str = Field(..., min_length=1, max_length=20)
    description: str | None = Field(None, max_length=200)


class UpdateRegionRequest(_ApiModel):
    name: str | None = Field(None, min_length=1, max_length=20)
    description: str | None = Field(None, max_length=200)


class RegionResponse(_ApiModel):
    id: str
    name: str
    description: str | None
    root_node_id: str
    color: str | None = None
    created_at: UtcTime
    last_active_at: UtcTime | None = None


class RegionListResponse(_ApiModel):
    regions: list[RegionResponse]


class SourceResponse(_ApiModel):
    source_id: str
    kind: str
    through: str | None


class NodeResponse(_ApiModel):
    id: str
    region_id: str
    parent_id: str | None
    fork_message_id: str | None
    legacy_unanchored: bool
    virtual: bool
    suggested_question: str | None
    abstraction_reason: str | None
    sources: list[SourceResponse]
    title: str
    depth: int
    created_at: UtcTime
    last_active_at: UtcTime | None = None
    rounds: int = 0
    knowledge_count: int = 0
    # 由哪次融合长出来的；正作为来源参与哪次融合，这时只能看
    merge_id: str | None = None
    locked_by: str | None = None


class CreateNodeRequest(_ApiModel):
    title: str = Field(..., min_length=1, max_length=20)
    parent_id: str | None = Field(None, max_length=64)


class CreateChildNodeRequest(_ApiModel):
    id: NewId = None
    title: str = Field(..., min_length=1, max_length=20)
    fork_message_id: str | None = Field(None, max_length=64)


class NodeTitleRequest(_ApiModel):
    title: str = Field(..., min_length=1, max_length=20)


class NewNodeRequest(NodeTitleRequest):
    id: NewId = None


class AbstractionPreview(_ApiModel):
    draft_id: str | None
    node_ids: list[str]
    parent: str | None
    reason: str
    siblings: list[str]


class ApplyAbstractionRequest(_ApiModel):
    draft_id: str = Field(..., min_length=1, max_length=64)


class MessageRequest(_ApiModel):
    content: str = Field(..., min_length=1)
    request_id: str | None = Field(None, min_length=1, max_length=64)


class ContextTraceResponse(_ApiModel):
    own_messages: int
    inherited_messages: int
    summarized_nodes: list[str]
    knowledge_ids: list[str]
    merge_ids: list[str] = []


class MessageResponse(_ApiModel):
    id: str
    node_id: str
    role: str
    content: str
    created_at: UtcTime
    seq: int
    status: str
    request_id: str | None
    context: ContextTraceResponse | None = None


class AdoptCapsuleRequest(_ApiModel):
    region_id: str = Field(..., min_length=1, max_length=64)
    # 在图谱上放下的位置；放到区域名字上就不带，由程序排
    x: float | None = Field(None, allow_inf_nan=False)
    y: float | None = Field(None, allow_inf_nan=False)


class StepResponse(_ApiModel):
    seq: int
    kind: str
    at: UtcTime
    node_id: str | None
    data: dict[str, Any]
    inferred: bool
    texts: list[str]


class LayoutPositionRequest(_ApiModel):
    node_id: str
    x: float
    y: float


class LayoutRequest(_ApiModel):
    positions: list[LayoutPositionRequest]


class LayoutPositionResponse(_ApiModel):
    node_id: str
    x: float
    y: float


class LayoutResponse(_ApiModel):
    positions: list[LayoutPositionResponse]


class AnalysisRequest(_ApiModel):
    message_id: str


class FollowUpsResponse(_ApiModel):
    questions: list[str]


class KnowledgeResponse(_ApiModel):
    id: str
    region_id: str
    node_id: str
    source_message_id: str
    content: str
    created_at: UtcTime
    score: float | None = None
    matched_keywords: list[str] = Field(default_factory=list)


class SourceResponse(_ApiModel):
    message_id: str
    node_id: str
    node_title: str
    seq: int
    role: str


class ReportResponse(_ApiModel):
    id: str
    region_id: str
    content: dict[str, Any]
    stale: bool
    created_at: UtcTime
    sources: list[SourceResponse] = Field(default_factory=list)
    new_rounds: int = 0


class ModelSettingsRequest(_ApiModel):
    provider: Literal["fake", "openai"]
    model: str = Field("", max_length=200)
    base_url: str = Field("", max_length=500)
    api_key: str | None = Field(None, max_length=500)


class ModelSettingsResponse(_ApiModel):
    """刻意没有密钥字段：只告诉界面哪些地址已经有密钥。"""

    provider: str
    model: str
    base_url: str
    key_origins: list[str]
    locked: bool


class StorageResponse(_ApiModel):
    """对话存在哪个文件里，方便用户自己备份。"""

    database: str


class ConnectionCheckResponse(_ApiModel):
    ok: bool
    message: str
    latency_ms: int | None = None


class UpdateStatusResponse(_ApiModel):
    supported: bool
    current: str
    stage: UpdateStage
    latest: str | None = None
    notes: str = ""
    progress: int = 0
    message: str | None = None


class RelationPreviewRequest(_ApiModel):
    # 不给就看整个区域
    focus_id: str | None = Field(None, min_length=1, max_length=64)
    mode: Literal["local"] = "local"
    limit: int | None = Field(None, ge=1, le=50)


class EvidenceResponse(_ApiModel):
    node_id: str
    message_id: str
    seq: int
    role: str
    start: int
    end: int
    revision: str
    quote: str


class _Evidences(_ApiModel):
    from_: list[EvidenceResponse] = Field(alias="from")
    to: list[EvidenceResponse]


class ProposalResponse(_ApiModel):
    id: str
    from_id: str
    to_id: str
    kind: str
    method: str
    rank_score: float
    words: list[str]
    reason: str
    evidence: _Evidences


class _Coverage(_ApiModel):
    eligible: int
    skipped: int
    complete: bool
    unconfirmed: int
    unanswered: int
    left_out_questions: int
    connected: int


class RelationPreviewResponse(_ApiModel):
    revision: str
    coverage: _Coverage
    total: int
    items: list[ProposalResponse]


class MergePreviewRequest(_ApiModel):
    source_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(..., min_length=2, max_length=2)
    # local 在本机摘录，不花钱；model 请模型提炼，调用一次
    mode: Literal["local", "model"] = "local"


class _Option(_ApiModel):
    id: str
    node_id: str
    kind: str
    text: str
    quotes: list[EvidenceResponse]


class _SourceRead(_ApiModel):
    node_id: str
    turns_read: int
    turns: int


class MergePreviewResponse(_ApiModel):
    draft_id: str
    options: list[_Option]
    sources: list[_SourceRead]


class MergeRequest(_ApiModel):
    # 融合和新节点的编号都由界面起。同一个 id 只会融合一次
    id: str = Field(..., pattern=UUID_TEXT)
    node_id: str = Field(..., pattern=UUID_TEXT)
    draft_id: str = Field(..., min_length=1, max_length=64)
    selected_ids: list[Annotated[str, Field(max_length=8)]] = Field(..., min_length=2, max_length=12)
    question: str = Field("", max_length=200)


class _MergeSource(_ApiModel):
    node_id: str
    # 来源已经删掉就是空
    title: str | None


class _Section(_ApiModel):
    text: str
    quotes: list[EvidenceResponse]


class MergeResponse(_ApiModel):
    id: str
    region_id: str
    result_id: str
    active: bool
    question: str
    created_at: UtcTime
    sources: list[_MergeSource]
    sections: list[_Section]
    disputes: list[_Section]


class ExtendRequest(_ApiModel):
    id: NewId = None
    # 参考的节点，和从哪个节点的哪条回答继续
    source_id: str = Field(..., min_length=1, max_length=64)
    target_id: str = Field(..., min_length=1, max_length=64)
    fork_message_id: str = Field(..., min_length=1, max_length=64)
    title: str = Field(..., min_length=1, max_length=20)
