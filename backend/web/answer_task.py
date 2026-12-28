"""在所点回答上生成内容。三种操作共享配置、取消、回执和提交边界。"""
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated, Literal, TypeVar

from fastapi import Depends, Request
from pydantic import ConfigDict, Field

from app.deps import get_llm_client, get_model_profiles, get_operations, get_settings_store
from domain.figures import Figure
from domain.model_profiles import ModelProfiles
from domain.ports import LLMClient, ModelSettingsStore
from domain.practice import Practice
from services.answer_context import AnswerModel, Source
from services.operations import Operations, Settle
from services.profile_service import require_model_version
from web.run_task import run_task
from web.schemas.base import ApiModel, KnownId, UUID_TEXT

T = TypeVar("T", Figure, Practice)


class GenerationRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(pattern=UUID_TEXT)
    region_id: KnownId
    model_version: int = Field(ge=0, strict=True)


class AnswerRequest(GenerationRequest):
    message_id: KnownId
    revision: str = Field(pattern=r"^[0-9a-f]{16}$")

    def source(self, node_id: str) -> Source:
        return Source(node_id, self.region_id, self.message_id, self.revision)


@dataclass
class AnswerTask:
    request: Request
    node_id: str
    profiles: ModelProfiles
    client: LLMClient
    settings: ModelSettingsStore
    operations: Operations

    async def run(self, req: GenerationRequest, action: Literal["illustration", "practice"],
                  create: Callable[[AnswerModel], Awaitable[T]], recall: Callable[[str | None], Awaitable[T]],
                  **extra: str) -> T:
        async def work(settle: Settle) -> T:
            require_model_version(self.profiles.version, req.model_version)
            started = False

            def guard() -> None:
                nonlocal started
                require_model_version(self.settings.load_profiles().version, req.model_version, started=started)
                started = True

            model = AnswerModel(self.profiles.chat, self.client, guard,
                                lambda phase: self.operations.show_phase(req.request_id, phase))
            result = await create(model)
            guard()
            await settle(result.id)
            return result

        # 保留历史请求指纹。只读找回已提交的结果不重新申请模型授权。
        inputs = {"nodeId": self.node_id, **extra, **req.model_dump()}
        pending = self.operations.run(req.request_id, req.region_id, action, inputs, work, recall)
        return await run_task(self.request, pending, model_errors=True)


async def _task(request: Request, node_id: str, profiles: ModelProfiles = Depends(get_model_profiles),
                client: LLMClient = Depends(get_llm_client), settings: ModelSettingsStore = Depends(get_settings_store),
                operations: Operations = Depends(get_operations)) -> AnswerTask:
    return AnswerTask(request, node_id, profiles, client, settings, operations)


Generation = Annotated[AnswerTask, Depends(_task)]
