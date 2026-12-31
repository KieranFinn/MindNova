"""模型设置、数据文件和更新。"""

from typing import Literal

from pydantic import ConfigDict, Field

from domain.model_profiles import ID, Capability, Effort, IntentSource, Task
from domain.local_intent import Command, Variant
from domain.storage import StorageUsage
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


class CatalogRequest(ApiModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    scope: Literal["local", "chat", "template"]
    base_url: str = Field(min_length=1, max_length=500)
    expected_version: int = Field(ge=0)
    profile_id: str | None = Field(None, pattern=ID)
    api_key: str | None = Field(None, max_length=500, repr=False)


class ListedModelResponse(ApiModel):
    id: str
    size_bytes: int | None
    parameters: str | None
    quantization: str | None
    context_window: int | None
    cloud: bool
    embedding_only: bool
    max_output_tokens: int | None = None
    reasoning_efforts: list[str] = Field(default_factory=list)
    default_effort: str | None = None
    can_disable_thinking: bool = False


class CatalogResponse(ApiModel):
    source: Literal["ollama", "openai"]
    models: list[ListedModelResponse]
    partial: bool


class ChatQuickRequest(ApiModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: int = Field(ge=0)
    profile_id: str = Field(pattern=ID)
    model: str | None = Field(None, min_length=1, max_length=200)
    effort: Effort | None = None
    input_budget: int | None = Field(None, ge=128, le=2_000_000)
    context_window: int | None = Field(None, ge=1, lt=2**53)


class ChatQuickResponse(ApiModel):
    profile_id: str
    default_budget: int
    input_budget: int | None = None
    output_limit: int | None = None
    effort: Effort | None = None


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
    intent_source: IntentSource | None = None


class ProbeRequest(PaidRequest):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_version: int = Field(ge=0)
    capability: Capability


class ProfileResponse(ApiModel):
    id: str
    chat_model: str | None = Field(None, exclude_if=lambda v: v is None)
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
    chat_quick: ChatQuickResponse | None = Field(None, exclude_if=lambda v: v is None)
    profiles: list[ProfileResponse]
    default_id: str
    tasks: dict[Task, str]
    intent_source: IntentSource | None = Field(None, exclude_if=lambda v: v is None)
    version: int
    locked: bool
    problem: str | None


class TaskModelResponse(ApiModel):
    profile_name: str | None = None
    provider: str
    model: str
    base_url: str


class LocalRequest(ApiModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    command: Command
    variant: Variant | None = None
    revision: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")


class WeightResponse(ApiModel):
    variant: Variant
    size: int
    partial: int
    installed: bool


class InferenceResponse(ApiModel):
    startup_ms: int
    load_ms: int
    first_ms: int
    elapsed_ms: int
    input_tokens: int
    output_tokens: int
    peak_resident: int
    peak_footprint: int
    peak_metal: int
    allocated: int
    capacity: int
    reused_tokens: int = 0


class LocalResponse(ApiModel):
    selected: Variant | None
    revision: str | None
    choices: list[WeightResponse]
    stage: Literal["idle", "downloading", "verifying", "loading", "running", "loaded"]
    target: Variant | None
    problem: str | None
    usage: InferenceResponse | None = None
    invalid: bool = False


class ModelSettingsResponse(ApiModel):
    """刻意没有密钥字段：只告诉界面哪些地址已经有密钥。"""

    provider: str
    chat_quick: ChatQuickResponse | None = None
    model: str
    base_url: str
    key_origins: list[str]
    chat_ready: bool | None = None
    locked: bool
    version: int | None = None
    profile_name: str | None = None
    task_models: dict[Task, TaskModelResponse] | None = None
    local_intent: LocalResponse | None = None
    intent_source: IntentSource | None = None
    problem: str | None = None


class StorageResponse(ApiModel):
    """对话存在哪个文件里，方便用户自己备份。"""

    database: str
    usage: StorageUsage | None = None


class ConnectionCheckResponse(ApiModel):
    ok: bool
    message: str
    code: str | None = Field(None, exclude_if=lambda v: v is None)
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
