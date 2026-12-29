"""区域、节点、抽象、图谱坐标和演化记录。"""

from typing import Any

from pydantic import ConfigDict, Field

from domain.node import LEGACY_TITLE_LIMIT, Placement
from web.schemas.analysis import ModelRequest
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
    research_count: int | None = Field(default=None, exclude_if=lambda value: value is None)
    # 由哪次融合长出来的；正作为来源参与哪次融合，这时只能看
    merge_id: str | None = None
    locked_by: str | None = None
    placement: Placement = "main"
    adoption_version: int | None = None
    has_references: bool = False


class CreateNodeRequest(ApiModel):
    title: str = Field(..., min_length=1, max_length=20)
    parent_id: str | None = Field(None, max_length=64)


class CreateChildNodeRequest(ApiModel):
    id: NewId = None
    title: str = Field(..., min_length=1, max_length=20)
    fork_message_id: str | None = Field(None, max_length=64)
    selection: str | None = Field(None, min_length=1)


class NodeTitleRequest(ApiModel):
    title: str = Field(..., min_length=1, max_length=20)


class PlacementPoint(ApiModel):
    model_config = ConfigDict(extra="forbid")
    x: float = Field(strict=True, allow_inf_nan=False)
    y: float = Field(strict=True, allow_inf_nan=False)


class SpaceStateRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")
    parent: KnownId | None
    placement: Placement
    point: PlacementPoint | None


class SpaceMoveRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")
    region_id: KnownId
    adoption: int | None = Field(default=None, gt=0, strict=True)
    before: SpaceStateRequest
    after: SpaceStateRequest
    expected_entry: KnownId | None = None
    restore_entry: bool = Field(default=False, strict=True)


class PlacementRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")
    placement: Placement
    region_id: KnownId | None = None
    companion_id: KnownId | None = None
    at: PlacementPoint | None = None


class NewNodeRequest(NodeTitleRequest):
    id: NewId = None


class AdoptCapsuleRequest(ApiModel):
    placement: Placement = "main"
    region_id: KnownId
    confirm_references: bool = Field(default=False, strict=True)
    # 在图谱上放下的位置；放到区域名字上就不带，由程序排
    x: float | None = Field(None, allow_inf_nan=False)
    y: float | None = Field(None, allow_inf_nan=False)


class RootExpectation(ApiModel):
    id: KnownId
    title: str = Field(min_length=1, max_length=LEGACY_TITLE_LIMIT)
    rounds: int | None = Field(default=None, ge=0, strict=True)


class AbstractionRequest(ModelRequest):
    expected_roots: list[RootExpectation] | None = None


class AbstractionPreview(ApiModel):
    draft_id: str | None
    node_ids: list[str]
    parent: str | None
    reason: str
    siblings: list[str]
    sibling_questions: list[str]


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
