"""提问、回答和小票。"""

from pydantic import Field

from web.schemas.base import ApiModel, UtcTime


class MessageRequest(ApiModel):
    content: str = Field(..., min_length=1)
    request_id: str | None = Field(None, min_length=1, max_length=64)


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


class EstimateRequest(ApiModel):
    question: str = Field("", max_length=200_000)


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
