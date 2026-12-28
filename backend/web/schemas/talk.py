"""提问、回答和小票。"""

from typing import Annotated

from pydantic import ConfigDict, Field, computed_field

from domain.context_policy import Restrictions
from domain.evidence import content_revision
from domain.figures import Choice, Focus, Mode
from domain.references import Selection
from domain.study import StudyChoice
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


class MessageRequest(TalkOptions):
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
    study_seqs: list[int] = Field(default_factory=list, exclude_if=lambda ids: not ids)
    study_details: list[str] = Field(default_factory=list, exclude_if=lambda ids: not ids)


class EstimateResponse(ApiModel):
    audit: dict | None = Field(None, exclude_if=lambda v: v is None)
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
