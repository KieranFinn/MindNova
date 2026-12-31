"""按触发时机合并补全字段。短期回执与本机界面的现场恢复分开。"""
import asyncio
import json
from contextlib import suppress
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field, StrictBool, StrictInt, field_validator
import anyio
from sse_starlette.sse import EventSourceResponse

from app.deps import get_model_profiles
from app.deps_study import get_embedded_intent, get_intent_service
from domain.intent import Mode, Plan, Prediction
from domain.node_basis import recipient
from domain.ports import LLMError, LLMOutputLimit
from services.answer_context import Source
from services.drafts import Drafts
from services.embedded_intent import EmbeddedIntent
from services.errors import AnalysisValidationError, ConflictError, ContextBudgetExceeded
from services.intent_service import IntentService, check_source
from services.intent_selection import SelectionMismatch, selection_preview
from services.intent_stream import IntentStream
from web.answer_task import AnswerRequest, Generation, GenerationRequest
from web.schemas.base import ApiModel, KnownId

router = APIRouter(prefix="/api/v1/nodes/{node_id}")
results: Drafts[Prediction] = Drafts()


def prediction_engine(profiles=Depends(get_model_profiles), local=Depends(get_embedded_intent)):
    """仅切换补全。节点整理与练习仍可使用同一份本机权重。"""
    if profiles.intent_source == "api":
        return None
    if profiles.intent_source == "local" and (not local or not local.status().selected):
        raise HTTPException(409, {"code": "local_unavailable", "message": "本机模型未就绪，已暂停预测。"})
    return local


class Options(GenerationRequest):
    local_revision: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    window: Literal[4096, 8192, 16384, 32768, 65536, 131072] = 131072
    memory_gb: Literal[3, 4] = 4
    idle_seconds: Literal[60, 300, 600, 900] = 300

    def plan(self, **options):
        return Plan(window=self.window, memory_gb=self.memory_gb, idle_seconds=self.idle_seconds, **options)


class IdeaOrigin(ApiModel):
    node_id: KnownId
    message_id: KnownId
    revision: str = Field(pattern=r"^[0-9a-f]{16}$")


class IdeaRequest(Options):
    automatic: StrictBool = False
    origin: IdeaOrigin | None = Field(None, exclude_if=lambda value: value is None)
    purpose: Literal["name", "opening"]
    title: str = Field(min_length=1, max_length=100)


class IntentRequest(AnswerRequest, Options):
    mode: Mode
    with_first: StrictBool = False
    with_directions: StrictBool = False
    automatic: StrictBool = False
    capsule: StrictBool = True
    limit: StrictInt | None = 4
    selection: str | None = Field(default=None, min_length=1)
    selection_occurrence: int = Field(default=0, ge=0, strict=True)
    adoption_version: int | None = Field(default=None, ge=1, strict=True)

    @field_validator("limit")
    @classmethod
    def valid_limit(cls, value: int | None) -> int | None:
        # null 表示不限。1 和 3 仅为兼容旧客户端，缺省仍为 4。
        if value not in (None, 1, 2, 3, 4, 8):
            raise ValueError("请使用可选的虚节点数量档位。")
        return value


class Direction(ApiModel):
    title: str
    question: str


class Suggestions(ApiModel):
    completion: str | None
    title: str | None
    branches: list[Direction]
    capsule: Direction | None
    first: str | None
    missing: list[str]
    study_proof: str | None = Field(None, exclude_if=lambda value: value is None)
    output_limited: bool = Field(False, exclude_if=lambda value: not value)


class CacheCheck(ApiModel):
    region_id: KnownId
    message_id: KnownId
    revision: str = Field(pattern=r"^[0-9a-f]{16}$")
    adoption_version: int | None = Field(default=None, ge=1, strict=True)
    local_revision: str = Field(pattern=r"^[0-9a-f]{32}$")
    model_version: int = Field(ge=0, strict=True)
    proof: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    detect_changes: StrictBool = False


@router.post("/intent/access")
async def cache_access(node_id: str, req: CacheCheck, service: IntentService = Depends(get_intent_service),
                       local: EmbeddedIntent | None = Depends(prediction_engine)) -> bool | dict[str, str]:
    """只核验本机缓存的来源。不创建生成记录，不读取或调用 API 模型。"""
    try:
        if not service.study or service.study.version != req.model_version or not check_source(local, req.local_revision):
            return False
        src = Source(node_id, req.region_id, req.message_id, req.revision)
        receiver = recipient(req.local_revision, "", req.model_version)
        snap = await service.verify(src, req.adoption_version, "chat", receiver)
        if req.proof and snap.study_proof == req.proof:
            return True
        # 只给获准的本机读者返回新版本标记。并发的作答据此合并，不返回题干或答题内容。
        if req.detect_changes and snap.feedback and snap.study_revision and snap.study_proof:
            return {"changed": snap.study_proof}
        return False
    except ValueError:
        return False


def _cached(region, key, proof, selected=False):
    row = (selection_preview if selected else results).recall(region, key)
    if row.study_proof != proof:
        raise ConflictError("学习参考来源已变化。")
    return row


async def _respond(req, job, infer, recall):
    if "text/event-stream" not in job.request.headers.get("accept", ""):
        return await job.run(req, "intent", lambda model: infer(model, None), recall)

    async def events():
        # 只留最新一帧，慢窗口不会积压整段输出。最终帧一定等完整校验及回执提交。
        changed = asyncio.Event()
        preview = None
        def publish(view):
            nonlocal preview
            preview = view
            changed.set()
        emit = (IntentStream(publish, mode=req.mode, first=req.with_first, directions=req.with_directions, limit=req.limit)
                if isinstance(req, IntentRequest) else IntentStream(publish, mode=req.purpose))
        task = asyncio.create_task(job.run(req, "intent", lambda model: infer(model, emit), recall, streamed=True))
        task.add_done_callback(lambda _: changed.set())
        try:
            while not task.done():
                await changed.wait()
                changed.clear()
                if not task.done() and preview is not None:
                    yield {"event": "preview", "data": json.dumps(preview, ensure_ascii=False)}
            result = Suggestions.model_validate(task.result())
            yield {"event": "suggestions", "data": result.model_dump_json(by_alias=True)}
        except SelectionMismatch:
            yield {"event": "error", "data": '{"code":"intent_selection_mismatch","message":"选区与当前回答不一致，请重新选择原文。"}'}
        except ContextBudgetExceeded:
            yield {"event": "error", "data": '{"code":"intent_budget","message":"当前预测模型的输入预算不足。"}'}
        except LLMOutputLimit:
            yield {"event": "error", "data": '{"code":"intent_output_limit","message":"预测达到输出上限，没有完整建议。"}'}
        except AnalysisValidationError:
            yield {"event": "error", "data": '{"code":"intent_format","message":"预测结果格式不完整。"}'}
        except (ConflictError, LLMError) as exc:
            if exc.code in ("llm_timeout", "intent_timeout"):
                yield {"event": "error", "data": '{"code":"intent_timeout","message":"预测超时。"}'}
            else:
                yield {"event": "error", "data": '{"code":"intent_failed","message":"未收到完整的建议，可继续输入。"}'}
        except Exception:
            # 异常可能包含服务返回的原文。预览只需报告失败，不回显底层异常。
            yield {"event": "error", "data": '{"code":"intent_failed","message":"未收到完整的建议，可继续输入。"}'}
        finally:
            task.cancel()
            with anyio.CancelScope(shield=True), suppress(asyncio.CancelledError, Exception):
                await task
    return EventSourceResponse(events())


@router.post("/intent", response_model=Suggestions)
async def intent(req: IntentRequest, job: Generation, service: IntentService = Depends(get_intent_service),
                 local: EmbeddedIntent | None = Depends(prediction_engine)):
    src = req.source(job.node_id)

    async def infer(model, emit):
        # 未启用笔记时，只有对话主模型本身在做补全才能合并生成灵感。
        shared = not req.local_revision and job.profiles.for_task("intent") == job.profiles.chat
        plan = req.plan(with_first=req.with_first, with_directions=req.with_directions, limit=req.limit,
                        automatic=req.automatic, capsule=req.capsule and shared)
        row = await service.infer(model, src, req.adoption_version, req.mode, req.selection, local, req.local_revision,
                                  plan, emit, occurrence=req.selection_occurrence)
        return row if req.selection else results.keep(src.region_id, row.id, row)

    async def recall(key):
        embedded = check_source(local, req.local_revision)
        receiver = recipient(req.local_revision, "", req.model_version) if embedded else ""
        snap = await service.verify(src, req.adoption_version, req.mode, receiver)
        return _cached(src.region_id, key, snap.study_proof, bool(req.selection))

    return await _respond(req, job, infer, recall)


@router.post("/intent/idea", response_model=Suggestions)
async def idea(req: IdeaRequest, job: Generation, service: IntentService = Depends(get_intent_service),
               local: EmbeddedIntent | None = Depends(prediction_engine)):
    origin = (Source(req.origin.node_id, req.region_id, req.origin.message_id, req.origin.revision)
              if req.origin else None)

    async def infer(model, emit):
        row = await service.idea(model, job.node_id, req.region_id, req.purpose, req.title, local,
                                 req.local_revision, req.plan(automatic=req.automatic or req.purpose == "opening"), emit, origin=origin)
        return results.keep(req.region_id, row.id, row)

    async def recall(key):
        embedded = check_source(local, req.local_revision)
        await service.idea_source(job.node_id, req.region_id, req.purpose, req.title)
        proof = None
        if origin:
            receiver = recipient(req.local_revision, "", req.model_version) if embedded else ""
            _, proof = await service.idea_input(job.node_id, req.purpose, origin, receiver)
        return _cached(req.region_id, key, proof)

    return await _respond(req, job, infer, recall)
