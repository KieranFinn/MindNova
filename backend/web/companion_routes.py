"""桌宠感知心情。只借用已选定的本机模型，不读对话，不写任何记录，也不会改用 API。"""
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import Field

from app.deps_study import get_embedded_intent
from domain.local_intent import ReviewInterrupted
from services.embedded_intent import EmbeddedIntent
from services.errors import ConflictError
from services.feeling_prompt import FeelingPrompt
from web.schemas.base import ApiModel

router = APIRouter(prefix="/api/v1/companion")


class FeelingRequest(ApiModel):
    text: str = Field(min_length=1, max_length=2000)
    local_revision: str = Field(pattern=r"^[0-9a-f]{32}$")
    memory_gb: Literal[3, 4] = 4
    idle_seconds: Literal[60, 300, 600, 900] = 300


@router.post("/feeling")
async def feeling(req: FeelingRequest, local: EmbeddedIntent | None = Depends(get_embedded_intent)) -> dict[str, str | int]:
    """没有本机模型、被正事打断或没看出来时返回空对象，桌宠照常自己玩。"""
    if not local or not req.text.strip():
        return {}
    try:
        data = await local.predict_feeling(FeelingPrompt(req.text.strip()).request, req.local_revision,
                                           req.memory_gb, req.idle_seconds)
    except (ConflictError, ReviewInterrupted):
        return {}
    return FeelingPrompt.read(data)
