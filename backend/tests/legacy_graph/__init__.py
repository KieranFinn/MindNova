"""在隔离测试库里复现早期版本的写入，供旧图谱数据和回放的兼容测试使用。"""
import httpx
import pytest_asyncio
from fastapi import FastAPI

from app.main import app
from . import group_routes, relation_routes, view_routes

# 单独的测试应用。正式服务既不挂载这些路由，也不依赖测试目录。
legacy = FastAPI()
legacy.dependency_overrides = app.dependency_overrides
for routes in (group_routes, relation_routes, view_routes):
    legacy.include_router(routes.router)
legacy.mount("/", app)


@pytest_asyncio.fixture
async def legacy_graph_client(client):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=legacy), base_url=client.base_url) as http:
        yield http
