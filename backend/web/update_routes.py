from fastapi import APIRouter, Depends

from app.deps import get_update_service
from services.update_service import UpdateService
from web.errors import http_error
from web.schemas.settings import UpdateStatusResponse

router = APIRouter(prefix="/api/v1/update")


@router.get("", response_model=UpdateStatusResponse)
async def get_update(service: UpdateService = Depends(get_update_service)):
    return service.status()


@router.post("/check", response_model=UpdateStatusResponse)
async def check_update(service: UpdateService = Depends(get_update_service)):
    try:
        return await service.check()
    except ValueError as error:
        raise http_error(error)


@router.post("/download", response_model=UpdateStatusResponse)
async def download_update(service: UpdateService = Depends(get_update_service)):
    try:
        return await service.start_download()
    except ValueError as error:
        raise http_error(error)
