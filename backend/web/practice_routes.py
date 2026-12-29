"""练习保存、调序分析和授权补题为三个独立入口。查看、批改、提示和重练不访问模型。"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import ConfigDict, Field, StrictBool

from app.deps import get_practices
from app.deps_study import get_embedded_intent, get_practice_analysis
from domain.practice import INITIAL, MAX_ITEMS, MAX_ROUNDS, Practice
from domain.practice_queue import Move, can_extend, offer_preload
from services.answer_practice import AnswerPractice, Refill
from services.embedded_intent import EmbeddedIntent
from services.errors import ConflictError
from web.answer_task import AnswerRequest, Generation
from web.errors import api_errors
from web.run_task import run_task
from web.schemas.base import UUID_TEXT, ApiModel, KnownId

router = APIRouter(prefix="/api/v1/nodes/{node_id}/practices")
Region = Annotated[str, Query(alias="regionId", min_length=1, max_length=64)]
Revision = Annotated[int, Field(ge=1, le=2**53-1, strict=True)]
Number = Annotated[int, Field(ge=1, le=MAX_ITEMS+1, strict=True)]


class ExtraQuestions(ApiModel):
    model_config = ConfigDict(extra="forbid")
    count: Number
    revision: Revision
    automatic: StrictBool
    scope: Literal["focus_once"]


class ContinuousQuestions(ApiModel):
    model_config = ConfigDict(extra="forbid")
    count: Number
    revision: Revision
    automatic: StrictBool
    scope: Literal["continuous"]
    lead: int = Field(ge=1, le=8, strict=True)
    batch: int = Field(ge=2, le=INITIAL, strict=True)
    coached: StrictBool


class NewPractice(AnswerRequest):
    previous_id: KnownId | None = None
    refill: ExtraQuestions | ContinuousQuestions | None = None


class Coach(ApiModel):
    model_config = ConfigDict(extra="forbid")
    region_id: KnownId
    revision: Revision
    model_version: int | None = Field(None, ge=0, strict=True)
    local_revision: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    memory_gb: Literal[3, 4] = 4
    idle_seconds: Literal[60, 300, 600, 900] = 300


class Header(ApiModel):
    id: str
    node_id: str
    message_id: str
    source_revision: str
    number: int
    title: str
    revision: int


class Sheet(Header):
    items: list[dict]
    rounds: list[list[int]]
    cursor: int
    orders: list[list[int]]
    helps: list[dict[str, str]]
    disputed: list[int]
    extendable: bool
    can_preload: bool
    offer_preload: bool
    shortfall: bool
    legacy: bool


def _sheet(row: Practice) -> Sheet:
    return Sheet(**vars(row), extendable=can_extend(row, automatic=False),
                 can_preload=can_extend(row, automatic=True), offer_preload=offer_preload(row),
                 shortfall=not row.legacy and len(row.items) < INITIAL)


class Progress(ApiModel):
    model_config = ConfigDict(extra="forbid")
    region_id: KnownId
    revision: Revision
    request_id: str = Field(pattern=UUID_TEXT)
    kind: Literal["pick", "hint", "reveal", "retry", "dispute"]
    question_id: KnownId | None = None
    option_id: KnownId | None = None
    case_id: KnownId | None = None
    case_step: int | None = Field(default=None,ge=0,le=31,strict=True)


@router.get("", response_model=list[Header])
async def list_practices(node_id: str, region_id: Region, service: AnswerPractice = Depends(get_practices)):
    with api_errors():
        return await service.entries(node_id, region_id)


@router.get("/{practice_id}", response_model=Sheet)
async def get_practice(node_id: str, practice_id: str, region_id: Region, service: AnswerPractice = Depends(get_practices)):
    with api_errors():
        return _sheet(await service.read(node_id, region_id, practice_id))


@router.post("", response_model=Sheet)
async def generate_practice(
    node_id: str, req: NewPractice, job: Generation, service: AnswerPractice = Depends(get_practices),
):
    extra = req.refill
    refill = Refill(**extra.model_dump(exclude={"scope"})) if extra else None

    async def recall(key: str | None) -> Practice:
        row = await service.read(node_id, req.region_id, key or "")
        if row.message_id != req.message_id or row.source_revision != req.revision:
            raise ConflictError("请重新读取练习。", "practice_changed")
        return row

    row = await job.run(req, "practice",
                        lambda model: service.create(req.source(node_id), req.previous_id, model, refill), recall)
    return _sheet(row)


@router.put("/{practice_id}", response_model=Sheet)
async def save_progress(node_id: str, practice_id: str, req: Progress, service: AnswerPractice = Depends(get_practices)):
    with api_errors():
        move = Move(req.kind, req.revision, req.request_id, req.question_id, req.option_id, req.case_id, req.case_step)
        return _sheet(await service.save(node_id, req.region_id, practice_id, move))


@router.post("/{practice_id}/coach")
async def coach_practice(node_id: str, practice_id: str, req: Coach, request: Request,
                         analyze=Depends(get_practice_analysis),
                         service: AnswerPractice = Depends(get_practices),
                         local: EmbeddedIntent | None = Depends(get_embedded_intent)):
    if req.model_version is not None and not req.local_revision:
        async def apply(model):
            return await service.coach(node_id, req.region_id, practice_id, req.revision, None,
                                       None, req.memory_gb, req.idle_seconds, api=model)
        with api_errors():
            pending = analyze(f"{node_id}:{practice_id}:{req.revision}", req.region_id, req.model_version, apply)
            return {"applied": await run_task(request, pending, model_errors=True)}
    if not local or not req.local_revision or req.model_version is not None:
        return {"applied": False}
    with api_errors():
        pending = service.coach(node_id, req.region_id, practice_id, req.revision, local,
                                req.local_revision, req.memory_gb, req.idle_seconds)
        return {"applied": await run_task(request, pending)}


class CaseResponse(ApiModel):
    id: str
    practice_id: str
    question: int
    question_id: str
    figure_id: str
    framework: str
    walk: dict
    targets: dict[str, int]
    state: dict
    revision: int
    from_case: str | None = None


class Position(ApiModel):
    model_config = ConfigDict(extra="forbid")
    revision: Revision
    region_id: KnownId
    state: dict


class ViewCase(ApiModel):
    model_config = ConfigDict(extra="forbid")
    region_id: KnownId
    request_id: str = Field(pattern=UUID_TEXT)
    attempt: int = Field(ge=1, le=MAX_ROUNDS, strict=True)
    number: Number
    step: int = Field(ge=0, le=31, strict=True)


@router.get("/{practice_id}/coverage")
async def coverage_page(node_id: str, practice_id: str, region_id: Region, service: AnswerPractice = Depends(get_practices)):
    with api_errors():
        return await service.coverage(node_id, region_id, practice_id)


@router.get("/{practice_id}/cases", response_model=list[CaseResponse])
async def practice_cases(node_id: str, practice_id: str, region_id: Region, service: AnswerPractice = Depends(get_practices)):
    with api_errors():
        return await service.paths(node_id, region_id, practice_id)


@router.put("/{practice_id}/cases/{case_id}")
async def save_case(node_id: str, practice_id: str, case_id: str, req: Position,
                    service: AnswerPractice = Depends(get_practices)):
    with api_errors():
        version = await service.position(node_id, region_id=req.region_id, practice_id=practice_id,
                                         case_id=case_id, revision=req.revision, state=req.state)
        return {"revision": version}


@router.post("/{practice_id}/cases/{case_id}/open")
async def open_case(node_id: str, practice_id: str, case_id: str, req: ViewCase,
                    service: AnswerPractice = Depends(get_practices)):
    with api_errors():
        await service.viewed(node_id, req.region_id, practice_id, case_id, req.attempt, req.number, req.step, req.request_id)
        return {"ok": True}
