from fastapi import APIRouter, Depends

from app.deps import get_operations
from services.operations import Operations
from web.errors import http_error
from web.schemas.operations import OperationResponse

router = APIRouter(prefix="/api/v1")


@router.get("/operations/{request_id}", response_model=OperationResponse)
async def get_operation(request_id: str, operations: Operations = Depends(get_operations)):
    try:
        return await operations.get(request_id)
    except ValueError as error:
        raise http_error(error)


@router.post("/operations/{request_id}/cancel", response_model=OperationResponse)
async def cancel_operation(request_id: str, operations: Operations = Depends(get_operations)):
    try:
        return await operations.cancel(request_id)
    except ValueError as error:
        raise http_error(error)
