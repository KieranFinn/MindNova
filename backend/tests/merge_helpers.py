"""融合测试共用的：两个聊过的节点、能看到每次发给模型什么的模型。"""

import json
import uuid

import pytest
from sqlalchemy import text

from app.deps import get_llm_client
from app.main import app
from infra.db import Base, get_db
from infra.llm_client import FakeLLMClient
from tests.http_helpers import ask, new_region


class Watching(FakeLLMClient):
    """记下每次发给模型的内容。answers 按任务的标记指定回答。"""

    def __init__(self, answers: dict[str, object] | None = None):
        super().__init__(chunk_delay=0)
        self.answers = answers or {}
        self.seen: list[str] = []

    async def chat_stream(self, messages, json_output=False):
        self.seen.append("\n".join(message["content"] for message in messages))
        for mark, answer in self.answers.items():
            if mark in messages[0]["content"]:
                yield answer if isinstance(answer, str) else json.dumps(answer, ensure_ascii=False)
                return
        async for chunk in super().chat_stream(messages, json_output):
            yield chunk


def watch(answers: dict[str, object] | None = None) -> Watching:
    llm = Watching(answers)
    app.dependency_overrides[get_llm_client] = lambda: llm
    return llm


def forbid(why: str) -> None:
    class Forbidden(FakeLLMClient):
        async def chat_stream(self, messages, json_output=False):
            pytest.fail(why)
            yield ""

    app.dependency_overrides[get_llm_client] = lambda: Forbidden(chunk_delay=0)


async def everything() -> dict[str, list[str]]:
    async for session in app.dependency_overrides[get_db]():
        return {
            name: sorted(map(str, (await session.execute(text(f"SELECT * FROM {name}"))).all())) for name in Base.metadata.tables
            if name != "operation_requests"  # 花过钱就要登记，没做成也一样
        }
    raise AssertionError


async def call(client, method: str, path: str, status: int = 200, **body) -> dict:
    response = await client.request(method, f"/api/v1{path}", json=body or None)
    assert response.status_code == status, response.text
    return response.json()


async def two(client, *, roots=False) -> tuple[str, str, str]:
    """一个区域，A 默认从起点分出来，B 是另一个起点，各聊两轮。"""
    region = await new_region(client, "训练")
    first = await ask(client, region["rootNodeId"], "先随便聊聊")
    if roots:
        a = (await call(client, "POST", f"/regions/{region['id']}/roots", title="学习率"))["id"]
    else:
        a = (await call(client, "POST", f"/nodes/{region['rootNodeId']}/children", title="学习率", forkMessageId=first["id"]))["id"]
    b = (await call(client, "POST", f"/regions/{region['id']}/roots", title="小批量"))["id"]
    for node_id, questions in ((a, ("步长太大会来回震荡吗", "秘密甲不要带走")), (b, ("样本太少梯度噪声会变大吗", "秘密乙不要带走"))):
        for question in questions:
            await ask(client, node_id, question)
    return region["id"], a, b


async def preview(client, region: str, a: str, b: str, status: int = 200, **more) -> dict:
    return await call(client, "POST", f"/regions/{region}/merges/preview", status, sourceIds=[a, b], **more)


def pick(draft: dict, *words: str) -> list[str]:
    return [option["id"] for option in draft["options"] if any(word in option["text"] for word in words)]


def new_id() -> str:
    return str(uuid.uuid4())


async def merge(client, region: str, a: str, b: str, status: int = 200, **more) -> dict:
    draft = await preview(client, region, a, b)
    body = {"id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": pick(draft, "步长", "梯度噪声"), **more}
    return await call(client, "POST", f"/regions/{region}/merges/apply", status, **body)


async def nodes_of(client, region: str) -> dict[str, dict]:
    return {node["id"]: node for node in await call(client, "GET", f"/regions/{region}/nodes")}
