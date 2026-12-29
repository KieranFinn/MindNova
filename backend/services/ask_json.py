"""请模型返回一个 JSON 对象，读不懂就当失败，不自动重问。"""

import logging
from typing import Any

from domain.message import LLMMessage
from domain.model_json import read_object
from domain.ports import LLMClient
from services.errors import AnalysisValidationError
from services.inference_timing import first_chunk

logger = logging.getLogger(__name__)
BAD_FORMAT = "模型这次返回的格式不对，请重试"


async def ask_json(llm_client: LLMClient, system: str, user: str) -> dict[str, Any]:
    messages: list[LLMMessage] = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    chunks = []
    async for chunk in llm_client.chat_stream(messages, json_output=True):
        first_chunk(chunk)
        chunks.append(chunk)
    answer = "".join(chunks)
    value = read_object(answer)
    if value is None:
        # 只记长度，不记内容
        logger.warning("Unreadable model JSON: %d chars, closed=%s", len(answer), answer.rstrip().endswith("}"))
        raise AnalysisValidationError(BAD_FORMAT)
    return value
