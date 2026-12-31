"""设置的出入口。校验错误也不回显提交的内容，防止原始请求里的密钥被带出来。"""

import hashlib
import secrets
import uuid
from typing import Annotated, Awaitable, Callable

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute

from app.deps import get_database_path, get_operations, get_profile_service, get_region_service, get_settings_service, get_default_budget
from app.deps_study import get_embedded_intent
from domain.model_profiles import ID, ModelProfiles
from services.drafts import Drafts
from services.embedded_intent import EmbeddedIntent
from services.operations import Operations, Settle
from services.profile_service import ProfileService
from services.region_service import RegionService
from services.settings_service import ConnectionCheck, SettingsService
from web.errors import api_errors, http_error
from web.run_task import run_task
from web.schemas.settings import (
    CatalogRequest, CatalogResponse, ConnectionCheckResponse, ConnectionRequest, ModelSettingsRequest, ModelSettingsResponse,
    ChatQuickRequest, ChatQuickResponse, LocalRequest, LocalResponse,
    ProbeRequest, ProfileRequest, ProfileResponse, ProfilesResponse, StorageResponse, TaskModelResponse, TaskRequest,
)


class SettingsRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def protected(request: Request) -> Response:
            try:
                return await handle(request)
            except RequestValidationError:
                raise HTTPException(422, "请检查模板名称、地址、模型能力和输入输出上限") from None
            except ValueError as error:
                raise http_error(error) from None
            except OSError:
                raise HTTPException(500, {"code": "settings_write", "message": "保存模型设置失败，请检查文件权限"}) from None

        return protected


router = APIRouter(prefix="/api/v1/settings", route_class=SettingsRoute)
ProfileId = Annotated[str, Path(pattern=ID)]
_checks = Drafts[ConnectionCheck]()
_SCOPE = "@settings"
_SESSION = secrets.token_bytes(32)
Local = Annotated[EmbeddedIntent | None, Depends(get_embedded_intent)]


@router.get("/local-intent", response_model=LocalResponse, response_model_exclude_none=True)
async def local_status(local: Local, response: Response):
    response.headers["Cache-Control"] = "no-store"
    if not local:
        raise HTTPException(404, "当前环境没有本机意图引擎。")
    return local.status()


@router.post("/local-intent", response_model=LocalResponse, response_model_exclude_none=True)
async def manage_local(req: LocalRequest, local: Local, response: Response):
    response.headers["Cache-Control"] = "no-store"
    if not local:
        raise HTTPException(404, "当前环境没有本机意图引擎。")
    with api_errors():
        return await local.manage(req.command, req.variant, req.revision)


@router.get("/model", response_model=ModelSettingsResponse, response_model_exclude_none=True)
async def get_model_settings(
    local: Local,
    service: SettingsService = Depends(get_settings_service), include_version: bool = Query(False, alias="includeVersion"),
):
    return _response(service, include_version, local)


@router.get("/storage", response_model=StorageResponse, response_model_exclude_none=True)
async def get_storage(
    response: Response, database: str = Depends(get_database_path), usage: bool = False,
    service: RegionService = Depends(get_region_service),
):
    response.headers["Cache-Control"] = "private, no-store"
    try:
        return StorageResponse(database=database, usage=await service.storage_usage() if usage else None)
    except OSError:
        raise HTTPException(503, "暂时无法读取本机占用，请刷新重试。") from None


@router.put("/model", response_model=ModelSettingsResponse, response_model_exclude_none=True)
async def save_model_settings(
    req: ModelSettingsRequest,
    local: Local,
    service: SettingsService = Depends(get_settings_service),
):
    service.save(req.provider, req.model, req.base_url, req.api_key, req.expected_version)
    return _response(service, req.expected_version is not None, local)


@router.post("/model/catalog", response_model=CatalogResponse, response_model_exclude_none=True,
             response_model_exclude_defaults=True)
async def model_catalog(req: CatalogRequest, response: Response, service: SettingsService = Depends(get_settings_service)):
    response.headers["Cache-Control"] = "no-store"
    with api_errors(model_errors=True):
        return await service.catalog(**req.model_dump())


@router.put("/model/quick", response_model=ModelSettingsResponse, response_model_exclude_none=True)
async def save_chat_quick(
    req: ChatQuickRequest, local: Local, profiles: ProfileService = Depends(get_profile_service),
    service: SettingsService = Depends(get_settings_service),
):
    profiles.quick(**req.model_dump(exclude_unset=True))
    return _response(service, True, local)


@router.post("/model/test", response_model=ConnectionCheckResponse)
async def test_model_settings(
    req: ConnectionRequest,
    request: Request,
    service: SettingsService = Depends(get_settings_service),
    operations: Operations = Depends(get_operations),
):
    # 只用于辨认本次运行中同一编号是否换了输入。随机密钥不落盘。
    marker = hashlib.blake2b((req.api_key or "").encode(), key=_SESSION, digest_size=16).hexdigest()
    return await _check(
        request, operations, req.request_id, {"model": req.model, "provider": req.provider, "origin": req.base_url,
                                     "marker": marker, "version": req.expected_version},
        lambda: service.check(req.provider, req.model, req.base_url, req.api_key, req.expected_version),
    )


def _quick(state: ModelProfiles) -> ChatQuickResponse | None:
    profile = state.chat_template
    if profile.settings.provider != "openai":
        return None
    choice = profile.choice
    return ChatQuickResponse(
        profile_id=profile.id, default_budget=profile.default_budget(get_default_budget()),
        input_budget=choice.input_budget if choice else None, output_limit=profile.output_limit,
        effort=choice.effort if choice else None,
    )


def _response(service: SettingsService, include_version: bool, local: EmbeddedIntent | None = None) -> ModelSettingsResponse:
    state = service.store.load_profiles()
    settings = state.chat.settings
    return ModelSettingsResponse(
        provider=settings.provider,
        model=settings.model,
        chat_quick=_quick(state) if include_version else None,
        base_url=settings.base_url,
        key_origins=service.key_origins(),
        # 判断当前实际对话模板，不能拿同一服务上其他模板的可用状态代替。
        chat_ready=(settings.provider != "fake" and settings.ready) if service.real_only and include_version else None,
        local_intent=LocalResponse.model_validate(local.status()) if local and include_version else None,
        intent_source=state.intent_source if include_version else None,
        locked=state.locked,
        version=state.version if include_version else None,
        profile_name=state.chat.name if include_version else None,
        problem=state.problem,
        task_models={
            task: TaskModelResponse(
                profile_name=profile.name if include_version else None,
                provider=profile.settings.provider, model=profile.settings.model, base_url=profile.settings.base_url,
            )
            for task in state.tasks if task != "chat" and (profile := state.for_task(task))
        } or None,
    )


@router.get("/model-profiles", response_model=ProfilesResponse)
async def profiles(service: ProfileService = Depends(get_profile_service)):
    return _public(service.current())


@router.put("/model-profiles/{profile_id}", response_model=ProfilesResponse)
async def put_profile(profile_id: ProfileId, req: ProfileRequest, service: ProfileService = Depends(get_profile_service)):
    return _public(service.put(profile_id, **req.model_dump()))


@router.delete("/model-profiles/{profile_id}", response_model=ProfilesResponse)
async def delete_profile(
    profile_id: ProfileId, expected_version: int = Query(ge=0, alias="expectedVersion"),
    service: ProfileService = Depends(get_profile_service),
):
    return _public(service.delete(profile_id, expected_version))


@router.put("/model-tasks", response_model=ProfilesResponse)
async def assign_tasks(req: TaskRequest, service: ProfileService = Depends(get_profile_service)):
    return _public(service.assign(req.expected_version, req.default_id, req.tasks, req.intent_source))


@router.post("/model-profiles/{profile_id}/test", response_model=ConnectionCheckResponse)
async def test_profile(
    profile_id: ProfileId, req: ProbeRequest, request: Request,
    service: ProfileService = Depends(get_profile_service), operations: Operations = Depends(get_operations),
):
    return await _check(
        request, operations, req.request_id, {"profile": profile_id, "capability": req.capability, "version": req.expected_version},
        lambda: service.test(profile_id, req.expected_version, req.capability),
    )


async def _check(
    request: Request, operations: Operations, request_id: str | None, inputs: dict, run: Callable[[], Awaitable[ConnectionCheck]],
) -> ConnectionCheck:
    async def work(settle: Settle) -> ConnectionCheck:
        result, key = await run(), str(uuid.uuid4())
        await settle(key)
        return _checks.keep(_SCOPE, key, result)

    async def recall(key: str | None) -> ConnectionCheck:
        return _checks.recall(_SCOPE, key)

    return await run_task(request, operations.run(request_id, _SCOPE, "model_test", inputs, work, recall))


def _public(state: ModelProfiles) -> ProfilesResponse:
    items = [
        ProfileResponse(
            id=item.id, name=item.name, provider=item.settings.provider, model=item.settings.model,
            chat_model=item.choice.model if item.choice and item.choice.model != item.settings.model else None,
            base_url=item.settings.base_url, input_budget=item.input_budget, output_limit=item.output_limit,
            capabilities=list(item.capabilities), verified=list(item.verified),
            ready=item.settings.ready, has_key=bool(item.settings.api_key),
        )
        for item in state.profiles
    ]
    return ProfilesResponse(
        chat_quick=_quick(state),
        profiles=items, default_id=state.default_id, tasks=dict(state.tasks), version=state.version,
        intent_source=state.intent_source,
        locked=state.locked, problem=state.problem,
    )
