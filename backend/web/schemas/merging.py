"""融合和延伸。"""

from typing import Annotated, Literal

from pydantic import Field

from web.schemas.base import UUID_TEXT, ApiModel, KnownId, NewId, PaidRequest, UtcTime
from web.schemas.relations import EvidenceResponse


class MergePreviewRequest(PaidRequest):
    source_ids: list[KnownId] = Field(..., min_length=2, max_length=2)
    # local 在本机摘录，不花钱；model 请模型提炼，调用一次
    mode: Literal["local", "model"] = "local"


class _Option(ApiModel):
    id: str
    node_id: str
    kind: str
    text: str
    quotes: list[EvidenceResponse]


class _SourceRead(ApiModel):
    node_id: str
    turns_read: int
    turns: int


class MergePreviewResponse(ApiModel):
    draft_id: str
    options: list[_Option]
    sources: list[_SourceRead]


class MergeRequest(ApiModel):
    # 融合和新节点的编号都由界面起。id 也是请求编号：同一个只会融合一次
    id: str = Field(..., pattern=UUID_TEXT)
    node_id: str = Field(..., pattern=UUID_TEXT)
    draft_id: KnownId
    selected_ids: list[Annotated[str, Field(max_length=8)]] = Field(..., min_length=2, max_length=12)
    question: str = Field("", max_length=200)


class _MergeSource(ApiModel):
    node_id: str
    # 来源已经删掉就是空
    title: str | None


class _Section(ApiModel):
    text: str
    quotes: list[EvidenceResponse]


class MergeResponse(ApiModel):
    id: str
    region_id: str
    result_id: str
    active: bool
    question: str
    created_at: UtcTime
    sources: list[_MergeSource]
    sections: list[_Section]
    disputes: list[_Section]


class ExtendRequest(ApiModel):
    id: NewId = None
    # 参考的节点，和从哪个节点的哪条回答继续
    source_id: KnownId
    target_id: KnownId
    fork_message_id: KnownId
    title: str = Field(..., min_length=1, max_length=20)
