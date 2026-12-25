"""付费请求做到了哪一步。"""

from web.schemas.base import ApiModel, UtcTime


class OperationResponse(ApiModel):
    request_id: str
    region_id: str
    action: str
    state: str
    result_id: str | None
    error_code: str | None
    created_at: UtcTime
