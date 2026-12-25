"""模型设置、数据文件和更新。"""

from typing import Literal

from pydantic import Field

from domain.update import UpdateStage
from web.schemas.base import ApiModel


class ModelSettingsRequest(ApiModel):
    provider: Literal["fake", "openai"]
    model: str = Field("", max_length=200)
    base_url: str = Field("", max_length=500)
    api_key: str | None = Field(None, max_length=500)


class ModelSettingsResponse(ApiModel):
    """刻意没有密钥字段：只告诉界面哪些地址已经有密钥。"""

    provider: str
    model: str
    base_url: str
    key_origins: list[str]
    locked: bool


class StorageResponse(ApiModel):
    """对话存在哪个文件里，方便用户自己备份。"""

    database: str


class ConnectionCheckResponse(ApiModel):
    ok: bool
    message: str
    latency_ms: int | None = None


class UpdateStatusResponse(ApiModel):
    supported: bool
    current: str
    stage: UpdateStage
    latest: str | None = None
    notes: str = ""
    progress: int = 0
    message: str | None = None
