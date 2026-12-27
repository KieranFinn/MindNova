"""提问、回答和小票。"""

from pydantic import ConfigDict, Field, computed_field

from domain.evidence import content_revision
from domain.figures import Choice, Focus, Mode
from domain.references import Selection
from web.schemas.base import ApiModel, KnownId, UtcTime


class ReferenceRequest(ApiModel):
    reference_draft_id: KnownId | None = None
    selected_ids: list[KnownId] | None = Field(default=None, max_length=3)

    def selection(self) -> Selection | None:
        if self.selected_ids is None and self.reference_draft_id is None:
            return None
        if not self.reference_draft_id or not self.selected_ids or len(set(self.selected_ids)) != len(self.selected_ids):
            raise ValueError("请重新选择本次参考资料")
        return Selection(self.reference_draft_id, tuple(self.selected_ids))


class FigureTarget(ApiModel):
    model_config = ConfigDict(extra="forbid")

    id: KnownId
    revision: int = Field(..., ge=1, le=2**53 - 1, strict=True)


class TalkOptions(ReferenceRequest):
    figures: Mode | None = None
    figure: FigureTarget | None = None

    def choice(self) -> Choice:
        focus = Focus(self.figure.id, self.figure.revision) if self.figure else None
        if focus and self.figures == "off":
            raise ValueError("关闭图示时不能指定追问目标")
        return Choice(self.figures or ("auto" if focus else "off"), focus)


class MessageRequest(TalkOptions):
    content: str = Field(..., min_length=1)
    request_id: str | None = Field(None, min_length=1, max_length=64)
    model_version: int | None = Field(None, ge=0, strict=True)


class ContextTraceResponse(ApiModel):
    own_messages: int
    inherited_messages: int
    summarized_nodes: list[str]
    knowledge_ids: list[str]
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
    starting: bool = False
    request_id: KnownId | None = None


class ContextPartResponse(ApiModel):
    kind: str
    tokens: int
    count: int
    node_id: str | None
    title: str
    through: str | None
    seq: int | None
    ready: bool


class EstimateResponse(ApiModel):
    used: int
    limit: int
    missing: int
    parts: list[ContextPartResponse]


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
