"""付费请求做到了哪一步。"""

from pydantic import ConfigDict, StrictBool

from web.schemas.base import ApiModel, UtcTime


class CancelOperation(ApiModel):
    model_config = ConfigDict(extra="forbid")
    prevent_start: StrictBool = False


class OperationResponse(ApiModel):
    request_id: str
    region_id: str
    action: str
    state: str
    result_id: str | None
    error_code: str | None
    created_at: UtcTime
    phase: str | None = None
