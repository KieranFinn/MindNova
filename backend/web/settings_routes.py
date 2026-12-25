from fastapi import APIRouter, Depends

from app.deps import get_database_path, get_settings_service
from domain.model_settings import ModelSettings
from services.settings_service import SettingsService
from web.errors import http_error
from web.schemas.settings import ConnectionCheckResponse, ModelSettingsRequest, ModelSettingsResponse, StorageResponse

router = APIRouter(prefix="/api/v1/settings")


@router.get("/model", response_model=ModelSettingsResponse)
async def get_model_settings(service: SettingsService = Depends(get_settings_service)):
    return _response(service.current(), service)


@router.get("/storage", response_model=StorageResponse)
async def get_storage(database: str = Depends(get_database_path)):
    return StorageResponse(database=database)


@router.put("/model", response_model=ModelSettingsResponse)
async def save_model_settings(
    req: ModelSettingsRequest,
    service: SettingsService = Depends(get_settings_service),
):
    try:
        saved = service.save(req.provider, req.model, req.base_url, req.api_key)
        return _response(saved, service)
    except ValueError as error:
        raise http_error(error)


@router.post("/model/test", response_model=ConnectionCheckResponse)
async def test_model_settings(
    req: ModelSettingsRequest,
    service: SettingsService = Depends(get_settings_service),
):
    try:
        return await service.check(req.provider, req.model, req.base_url, req.api_key)
    except ValueError as error:
        raise http_error(error)


def _response(settings: ModelSettings, service: SettingsService) -> ModelSettingsResponse:
    return ModelSettingsResponse(
        provider=settings.provider,
        model=settings.model,
        base_url=settings.base_url,
        key_origins=service.key_origins(),
        locked=service.locked(),
    )
