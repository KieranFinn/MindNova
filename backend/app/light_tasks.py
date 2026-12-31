"""显式授权的轻量 API。每个业务事件最多一次，超时和失败均不自动重发。"""
from collections.abc import Awaitable, Callable
from typing import Literal
from uuid import NAMESPACE_URL, uuid5

from app.deps import _task_client
from services.answer_context import AnswerModel
from services.errors import ConflictError


async def once(task: Literal["nodeContext", "coach", "chat"], scope: str, region: str, version: int,
               profiles, settings, client, operations, work: Callable[[AnswerModel], Awaitable[bool]]) -> bool:
    profile = profiles.for_task(task)
    if (not profile or profile.settings.provider != "openai" or not profile.settings.ready
            or version != profiles.version or "structured" not in profile.capabilities):
        return False
    key = str(uuid5(NAMESPACE_URL, f"mindnova:{task}:{scope}"))
    if await operations.repo.get(key):
        return False

    def guard():
        if settings.load_profiles() != profiles:
            raise ConflictError("任务配置已变化，本次不再发送。")

    async def create(settle):
        guard()
        model = AnswerModel(profile, _task_client(task, profiles, client), guard, lambda _: None,
                            request_id=key, model_version=version)
        applied = await work(model)
        guard()
        await settle(None)
        return applied

    async def recalled(_):
        return False

    return await operations.run(key, region, "intent", {"task": task, "source": scope}, create, recalled)
