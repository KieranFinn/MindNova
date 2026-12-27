"""模型设置、数据文件和更新。"""

from typing import Literal

from pydantic import ConfigDict, Field

from domain.model_profiles import ID, Capability, Task
from domain.update import UpdateStage
from web.schemas.base import ApiModel, PaidRequest


class ModelSettingsRequest(ApiModel):
    provider: Literal["fake", "openai"]
    expected_version: int | None = Field(None, ge=0, strict=True)
    model: str = Field("", max_length=200)
    base_url: str = Field("", max_length=500)
    api_key: str | None = Field(None, max_length=500, repr=False)


class ConnectionRequest(ModelSettingsRequest, PaidRequest):
    pass


class ProfileRequest(ModelSettingsRequest):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: int = Field(ge=0)
    name: str = Field(min_length=1, max_length=64)
    input_budget: int | None = Field(None, ge=128, le=2_000_000)
    output_limit: int | None = Field(None, ge=1, le=2_000_000)
    capabilities: list[Capability] = Field(min_length=1, max_length=4)


class TaskRequest(ApiModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: int = Field(ge=0)
    default_id: str = Field(pattern=ID)
    tasks: dict[Task, str]


class ProbeRequest(PaidRequest):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: int = Field(ge=0)
    capability: Capability


class ProfileResponse(ApiModel):
    id: str
    name: str
    provider: Literal["openai", "fake"]
    model: str
    base_url: str
    input_budget: int | None
    output_limit: int | None
    capabilities: list[Capability]
    verified: list[Capability]
    ready: bool
    has_key: bool


class ProfilesResponse(ApiModel):
    profiles: list[ProfileResponse]
    default_id: str
    tasks: dict[Task, str]
    version: int
    locked: bool
    problem: str | None


class TaskModelResponse(ApiModel):
    profile_name: str | None = None
    provider: str
    model: str
    base_url: str


class ModelSettingsResponse(ApiModel):
    """刻意没有密钥字段：只告诉界面哪些地址已经有密钥。"""

    provider: str
    model: str
    base_url: str
    key_origins: list[str]
    locked: bool
    version: int | None = None
    profile_name: str | None = None
    task_models: dict[Task, TaskModelResponse] | None = None
    problem: str | None = None


class StorageResponse(ApiModel):
    """对话存在哪个文件里，方便用户自己备份。"""

    database: str


class ConnectionCheckResponse(ApiModel):
    ok: bool
    message: str
    latency_ms: int | None = None
    version: int | None = Field(None, exclude_if=lambda v: v is None)


class UpdateStatusResponse(ApiModel):
    supported: bool
    current: str
    stage: UpdateStage
    latest: str | None = None
    notes: str = ""
    progress: int = 0
    message: str | None = None
