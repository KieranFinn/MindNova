"""提问、回答和小票。"""

from typing import Annotated, Literal

from pydantic import ConfigDict, Field, computed_field, field_validator, model_validator

from domain.context_policy import Restrictions
from domain.evidence import content_revision
from domain.figures import Choice, Focus, Mode
from domain.study import StudyChoice
from web.schemas.base import ApiModel, KnownId, UtcTime


class SearchMessages(ApiModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=120)
    # 明确传 null 代表全部，不能因忘传当前节点而扩大范围。
    node_id: KnownId | None
    region_id: KnownId | None = None
    offset: int = Field(default=0, ge=0, le=10_000_000, strict=True)
    limit: int = Field(default=24, ge=1, le=50, strict=True)

    @field_validator("query")
    @classmethod
    def text_query(cls, text: str) -> str:
        if not text.strip() or "\0" in text:
            raise ValueError("请输入要查找的文字")
        return text.strip()

    @model_validator(mode="after")
    def check_scope(self):
        if (self.node_id is None) != (self.region_id is None):
            raise ValueError("请同时指定对话与所在区域")
        return self


class SearchEntry(ApiModel):
    node_id: str
    message_id: str
    region_id: str | None
    region_name: str | None
    title: str
    seq: int
    role: str
    before: str
    match: str
    after: str
    start: int
    node_created_at: UtcTime


class SearchResults(ApiModel):
    items: list[SearchEntry]
    more: bool


class FigureTarget(ApiModel):
    model_config = ConfigDict(extra="forbid")

    id: KnownId
    revision: int = Field(..., ge=1, le=2**53 - 1, strict=True)


class TalkOptions(ApiModel):
    # 不得静默忽略旧客户端要求附带的资料并继续调用模型。
    model_config = ConfigDict(extra="forbid")

    omit_sources: list[KnownId] = Field(default_factory=list, max_length=256)
    omit_context: list[Annotated[str, Field(pattern=r"^(turn|card):.{1,64}$")]] = Field(default_factory=list, max_length=256)

    def restrictions(self) -> Restrictions:
        return Restrictions(tuple(sorted(set(self.omit_sources))), tuple(sorted(set(self.omit_context))))

    practice_focus: KnownId | None = None
    skip_study: bool = False
    omit_study: list[int] = Field(default_factory=list, max_length=128)

    def study(self) -> StudyChoice:
        return StudyChoice(self.practice_focus, tuple(self.omit_study), self.skip_study)

    figures: Mode | None = None
    figure: FigureTarget | None = None

    def choice(self) -> Choice:
        focus = Focus(self.figure.id, self.figure.revision) if self.figure else None
        if focus and self.figures == "off":
            raise ValueError("关闭图示时不能指定追问目标")
        return Choice(self.figures or ("auto" if focus else "off"), focus)


class ReadAhead(ApiModel):
    """只提示本次自动预测已开启的字段。无正文、来源编号或自行发起预测的能力。"""
    model_config = ConfigDict(extra="forbid")
    chat: bool = Field(strict=True)
    first: bool = Field(strict=True)
    directions: bool = Field(strict=True)
    capsule: bool = Field(strict=True)
    limit: Literal[2, 4, 8] | None = 4


class ReviewBudget(ApiModel):
    model_config = ConfigDict(extra="forbid")
    source: Literal["local", "api"]
    join_prediction: bool = Field(False, strict=True)
    read_ahead: ReadAhead | None = None
    local_revision: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    window: Literal[4096, 8192, 16384, 32768, 65536, 131072] = 4096
    memory_gb: Literal[3, 4] = 4
    idle_seconds: Literal[60, 300, 600, 900] = 300


class MessageRequest(TalkOptions):
    node_review: ReviewBudget | None = None
    inspiration_token: str | None = Field(None, max_length=64)
    content: str = Field(..., min_length=1)
    request_id: str | None = Field(None, min_length=1, max_length=64)
    model_version: int | None = Field(None, ge=0, strict=True)


class ContextTraceResponse(ApiModel):
    audit: dict | None = Field(None, exclude_if=lambda v: v is None)
    own_messages: int
    inherited_messages: int
    summarized_nodes: list[str]
    knowledge_ids: list[str]
    knowledge_versions: list[int] = Field(default_factory=list, exclude_if=lambda ids: not ids)
    study_seqs: list[int] = Field(default_factory=list, exclude_if=lambda ids: not ids)
    study_cutoff: int | None = Field(None, exclude_if=lambda v: v is None)
    study_policy: int | None = Field(None, exclude_if=lambda v: v is None)
    merge_ids: list[str] = []
    # 估算占了多少、上限多少。以前的小票没有记
    used: int | None = None
    limit: int | None = None
    shortened: list[str] = []
    reference_ids: list[str] = Field(default_factory=list, exclude_if=lambda ids: not ids)
    figure_id: str | None = Field(None, exclude_if=lambda v: v is None)
    figure_revision: int | None = Field(None, exclude_if=lambda v: v is None)


class EstimateRequest(TalkOptions):
    question: str = Field("", max_length=200_000)
    request_id: KnownId | None = None
    include_preview: bool = False


class ContextPartResponse(ApiModel):
    kind: str
    tokens: int
    count: int
    node_id: str | None
    title: str
    through: str | None
    seq: int | None
    ready: bool
    study_seqs: list[int] = Field(default_factory=list, exclude_if=lambda ids: not ids)
    study_details: list[str] = Field(default_factory=list, exclude_if=lambda ids: not ids)


class PreviewTurn(ApiModel):
    message_id: str
    seq: int
    question: str
    answer: str


class PreviewSegment(ApiModel):
    node_id: str
    title: str
    opening: str
    excerpt: str
    turns: list[PreviewTurn]


class PreviewTopic(ApiModel):
    text: str
    merges: int


class PreviewProgress(ApiModel):
    seq: int
    initial: str
    question: str
    answer: str
    goal: str
    shift: str
    known: str
    open: str
    topics: list[PreviewTopic]


class PreviewSignal(ApiModel):
    concept: str
    observation: str
    change: str


class PreviewFork(ApiModel):
    node_id: str
    message_id: str
    title: str
    seq: int
    selection: str
    background: str


class InferenceStage(ApiModel):
    seq: int | None
    label: str
    kind: Literal["offline", "local", "api"]
    model: str
    elapsed_ms: float
    first_ms: float | None
    inference_ms: int | None
    status: Literal["running", "completed", "cancelled", "failed"]


class NodePreview(ApiModel):
    title: str
    runs: list[InferenceStage] = Field(default_factory=list)
    progress: PreviewProgress | None = None
    fork: PreviewFork | None = None
    feedback: list[PreviewSignal] = Field(default_factory=list)
    segments: list[PreviewSegment]


class EstimateResponse(ApiModel):
    audit: dict | None = Field(None, exclude_if=lambda v: v is None)
    preview: NodePreview | None = Field(None, exclude_if=lambda v: v is None)
    used: int
    limit: int
    missing: int
    parts: list[ContextPartResponse]


class ReceiptExcerpt(ApiModel):
    kind: str
    title: str
    node_id: str
    quote: str
    shortened: bool
    message_id: str | None = None
    seq: int | None = None
    role: str | None = None
    revision: str | None = None
    start: int | None = None
    end: int | None = None


class ReceiptResponse(ApiModel):
    entries: list[ReceiptExcerpt]
    unavailable: int


class MessageResponse(ApiModel):
    id: str
    node_id: str
    role: str
    content: str
    created_at: UtcTime
    seq: int
    status: str
    request_id: str | None
    context: ContextTraceResponse | None = None

    @computed_field
    @property
    def revision(self) -> str:
        return content_revision(self.content)
