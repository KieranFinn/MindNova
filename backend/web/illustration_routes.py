"""单条回答的图解操作。客户端只声明锚点。服务端沿该回答可见的对话路径收集材料。"""
from typing import Annotated, Literal

from pydantic import ConfigDict, Field, model_validator

from fastapi import APIRouter, Depends, Query

from app.deps import get_answer_illustrations
from domain.illustration_run import NoteConflict
from services.errors import ConflictError, NotFoundError, assert_unlocked
from services.web_illustration import WebIllustrations
from web.errors import api_errors
from web.schemas.base import ApiModel, KnownId, UUID_TEXT
from web.answer_task import AnswerRequest, Generation

router = APIRouter(prefix="/api/v1")


class RunResponse(ApiModel):
    id: str
    node_id: str
    message_id: str
    revision: str
    variant: Literal["studio"]
    model: str
    first_ms: int | None
    total_ms: int
    output_bytes: int
    tokens: int | None


class PageResponse(RunResponse):
    html: str


@router.get("/nodes/{node_id}/illustration-runs", response_model=list[RunResponse])
async def illustration_runs(node_id: str, region_id: KnownId = Query(alias="regionId"),
                            service: WebIllustrations = Depends(get_answer_illustrations)):
    with api_errors():
        return await service.runs(node_id, region_id)


@router.get("/nodes/{node_id}/illustration-runs/{key}", response_model=PageResponse)
async def illustration_page(node_id: str, key: KnownId, region_id: KnownId = Query(alias="regionId"),
                            service: WebIllustrations = Depends(get_answer_illustrations)):
    with api_errors():
        return await service.read(node_id, region_id, key)


@router.post("/nodes/{node_id}/illustrations/studio", response_model=PageResponse)
async def create_page(node_id: str, req: AnswerRequest, job: Generation,
                      service: WebIllustrations = Depends(get_answer_illustrations)):
    src = req.source(node_id)
    return await job.run(req, "illustration", lambda model: service.create(src, model),
                         lambda key: service.read(node_id, req.region_id, key or "", src), purpose="studio")

class StudioNote(ApiModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(pattern=UUID_TEXT)
    kind: Literal["checkpoint", "prediction", "review"]
    position: float = Field(ge=0, le=100000, allow_inf_nan=False, strict=True)
    fields: list[Annotated[str, Field(max_length=256)]] = Field(max_length=16)
    look: str = Field(min_length=1, max_length=180)
    why: str = Field(max_length=420)
    practice_id: KnownId | None = None
    question_id: KnownId | None = None
    question: str | None = Field(default=None, max_length=200)
    chosen: str | None = Field(default=None, max_length=160)
    expected: str | None = Field(default=None, max_length=160)
    reason: str | None = Field(default=None, max_length=420)

    @model_validator(mode="after")
    def validate_note(self):
        for value in (self.practice_id, self.question_id):
            if (value is not None) != (self.kind == "review"):
                raise ValueError("练习复看需要题目和练习编号")
        for value in (self.question, self.chosen, self.expected, self.reason):
            if (value is not None) != (self.kind == "prediction"):
                raise ValueError("预测需要问题、选择、结果和解释")
        return self


@router.get("/nodes/{node_id}/illustration-runs/{key}/notes", response_model=list[StudioNote],
            response_model_exclude_none=True)
async def notes(node_id: str, key: KnownId, region_id: KnownId = Query(alias="regionId"),
                service: WebIllustrations = Depends(get_answer_illustrations)):
    with api_errors():
        await service.read(node_id, region_id, key)
        return await service.store.notes(key)


@router.post("/nodes/{node_id}/illustration-runs/{key}/notes", response_model=StudioNote,
             response_model_exclude_none=True)
async def remember(node_id: str, key: KnownId, req: StudioNote, region_id: KnownId = Query(alias="regionId"),
                   service: WebIllustrations = Depends(get_answer_illustrations)):
    with api_errors():
        node = await service.nodes.get_by_id(node_id, for_update=True)
        if not node or node.region_id != region_id:
            raise NotFoundError("回答已移走或删除。")
        assert_unlocked(node)
        run = await service.read(node_id, region_id, key)
        try:
            await service.store.remember(run, region_id, req.model_dump(by_alias=True, exclude_none=True))
        except NoteConflict as exc:
            raise ConflictError(str(exc)) from exc
        return req
