from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.config import settings
from app.research_socket import research_socket
from app.timing import record_inference
from app.deps import get_settings_service, get_update_service
from infra.db import engine, init_db
from services.settings_service import SettingsService
from web import (
    analysis_routes,
    capsule_routes,
    conversation_routes,
    diagram_routes,
    drift_routes,
    figure_routes,
    group_routes,
    inspiration_routes,
    intent_routes,
    illustration_routes,
    practice_routes,
    merge_routes,
    operation_routes,
    relation_routes,
    research_region_routes,
    research_routes,
    routes,
    settings_routes,
    study_routes,
    update_routes,
    view_routes,
)


@asynccontextmanager
async def lifespan(instance: FastAPI):
    await init_db()
    async with research_socket(instance):
        try:
            yield
        finally:
            if reviews := getattr(instance.state, "node_reviews", None):
                await reviews.close()
            if local := getattr(instance.state, "embedded_intent", None):
                await local.close()
    await get_update_service().close()
    await engine.dispose()  # 正常关闭数据库，把最新内容并回主文件


app = FastAPI(title=settings.app_name, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_hosts)
for module in (
    research_region_routes,
    research_routes,
    inspiration_routes,
    intent_routes,
    drift_routes,
    study_routes,
    figure_routes,
    diagram_routes,
    illustration_routes,
    practice_routes,
    group_routes,
    view_routes,
    routes, capsule_routes, conversation_routes, analysis_routes, relation_routes, merge_routes, operation_routes, settings_routes, update_routes,
):
    timed = module in (intent_routes, conversation_routes, analysis_routes, diagram_routes,
                       practice_routes, illustration_routes, drift_routes)
    app.include_router(module.router, dependencies=[Depends(record_inference)] if timed else [])


@app.get("/health")
async def health(service: SettingsService = Depends(get_settings_service)):
    return {"status": "ok", "app": settings.app_name, "llm_provider": service.current().provider}
