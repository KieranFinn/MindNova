import re

from fastapi import APIRouter, Depends, HTTPException

from app.deps import get_operations
from services.operations import Operations
from web.errors import http_error
from web.schemas.base import UUID_TEXT
from web.schemas.operations import CancelOperation, OperationResponse

router = APIRouter(prefix="/api/v1")


@router.get("/operations/{request_id}", response_model=OperationResponse)
async def get_operation(request_id: str, operations: Operations = Depends(get_operations)):
    try:
        result = OperationResponse.model_validate(await operations.get(request_id))
        if result.state == "running":
            result.phase = operations.phase(request_id)
        return result
    except ValueError as error:
        raise http_error(error)


@router.post("/operations/{request_id}/cancel", response_model=OperationResponse)
async def cancel_operation(
    request_id: str, body: CancelOperation | None = None, operations: Operations = Depends(get_operations),
):
    prevent_start = bool(body and body.prevent_start)
    if prevent_start and not re.fullmatch(UUID_TEXT, request_id):
        raise HTTPException(422, "拦截迟到请求需要标准的小写 UUID")
    try:
        return await operations.cancel(request_id, prevent_start=prevent_start)
    except ValueError as error:
        raise http_error(error)
