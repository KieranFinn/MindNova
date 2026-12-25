"""区域、节点、抽象、图谱坐标和演化记录。"""

from typing import Any

from pydantic import Field

from domain.node import Placement
from web.schemas.base import ApiModel, KnownId, NewId, UtcTime


class CreateRegionRequest(ApiModel):
    id: NewId = None
    root_node_id: NewId = None
    name: str = Field(..., min_length=1, max_length=20)
    description: str | None = Field(None, max_length=200)


class UpdateRegionRequest(ApiModel):
    name: str | None = Field(None, min_length=1, max_length=20)
    description: str | None = Field(None, max_length=200)


class RegionResponse(ApiModel):
    id: str
    name: str
    description: str | None
    root_node_id: str
    color: str | None = None
    created_at: UtcTime
    last_active_at: UtcTime | None = None


class RegionListResponse(ApiModel):
    regions: list[RegionResponse]


class LinkResponse(ApiModel):
    source_id: str
    kind: str
    through: str | None


class NodeResponse(ApiModel):
    id: str
    region_id: str
    parent_id: str | None
    fork_message_id: str | None
    legacy_unanchored: bool
    virtual: bool
    suggested_question: str | None
    abstraction_reason: str | None
    sources: list[LinkResponse]
    title: str
    depth: int
    created_at: UtcTime
    last_active_at: UtcTime | None = None
    rounds: int = 0
    knowledge_count: int = 0
    # 由哪次融合长出来的；正作为来源参与哪次融合，这时只能看
    merge_id: str | None = None
    locked_by: str | None = None
    placement: Placement = "main"


class CreateNodeRequest(ApiModel):
    title: str = Field(..., min_length=1, max_length=20)
    parent_id: str | None = Field(None, max_length=64)


class CreateChildNodeRequest(ApiModel):
    id: NewId = None
    title: str = Field(..., min_length=1, max_length=20)
    fork_message_id: str | None = Field(None, max_length=64)


class NodeTitleRequest(ApiModel):
    title: str = Field(..., min_length=1, max_length=20)


class PlacementRequest(ApiModel):
    placement: Placement


class NewNodeRequest(NodeTitleRequest):
    id: NewId = None


class AdoptCapsuleRequest(ApiModel):
    region_id: KnownId
    # 在图谱上放下的位置；放到区域名字上就不带，由程序排
    x: float | None = Field(None, allow_inf_nan=False)
    y: float | None = Field(None, allow_inf_nan=False)


class AbstractionPreview(ApiModel):
    draft_id: str | None
    node_ids: list[str]
    parent: str | None
    reason: str
    siblings: list[str]


class ApplyAbstractionRequest(ApiModel):
    draft_id: KnownId


class LayoutPositionRequest(ApiModel):
    node_id: str
    x: float
    y: float


class LayoutRequest(ApiModel):
    positions: list[LayoutPositionRequest]


class LayoutPositionResponse(ApiModel):
    node_id: str
    x: float
    y: float


class LayoutResponse(ApiModel):
    positions: list[LayoutPositionResponse]


class StepResponse(ApiModel):
    seq: int
    kind: str
    at: UtcTime
    node_id: str | None
    data: dict[str, Any]
    inferred: bool
    texts: list[str]
