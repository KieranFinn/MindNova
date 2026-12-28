from fastapi import APIRouter, Depends

from app.deps import get_update_service
from services.update_service import UpdateService
from web.errors import api_errors
from web.schemas.settings import UpdateStatusResponse

router = APIRouter(prefix="/api/v1/update")


@router.get("", response_model=UpdateStatusResponse)
async def get_update(service: UpdateService = Depends(get_update_service)):
    return service.status()


@router.post("/check", response_model=UpdateStatusResponse)
async def check_update(service: UpdateService = Depends(get_update_service)):
    with api_errors():
        return await service.check()


@router.post("/download", response_model=UpdateStatusResponse)
async def download_update(service: UpdateService = Depends(get_update_service)):
    with api_errors():
        return await service.start_download()
