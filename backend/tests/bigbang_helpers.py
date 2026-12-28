"""只替换对话与报告模型的离线回答。取材、预览、版本、写入和回执仍走正式接口。"""
import json

from app.deps import get_llm_client
from app.main import app
from domain.datetime_utils import utc_now
from domain.message import Message
from infra.llm_client import FakeLLMClient
from tests.conftest import history_for
from tests.http_helpers import ask
from tests.merge_helpers import Watching, call, new_id

_PAIRS = (
    (("固定电压时，为什么串联电阻增加会使电流下降？", "串联后的总电阻变大。"),
     ("验证电压固定时，并联支路数量加倍会怎样影响电流？", "并联支路能同时导电。")),
    (("固定速度时，为什么车轮半径增加会使转速降低？", "车轮每转一圈走的路程变长。"),
     ("验证速度固定时，齿轮传动比翻倍会怎样影响转速？", "转动由齿轮的齿数决定。")),
)


async def recorded_pair(repo, region: str, node: str, *, second: bool = False) -> list[str]:
    """直接测试服务时也写入有出处的完成记录。只保存消息不足以证明是实际问答。"""
    ids = []
    history = history_for(repo.db)
    for question, answer in _PAIRS[int(second)]:
        q = await repo.save(Message(new_id(), node, "user", question, utc_now()))
        a = await repo.save(Message(new_id(), node, "assistant", answer, utc_now()))
        await history.record(region, "ask", node, question=q.id, answer=a.id, status=a.status)
        ids.append(a.id)
    await repo.db.commit()
    return ids


class ReportModel(Watching):
    def _answer(self, system: str, prompt: str) -> str:
        if not system.startswith("BIGBANG_JSON"):
            return super()._answer(system, prompt)
        left, right = json.loads(prompt)["先后两侧"]
        return json.dumps({
            "overview": "离线演示：对照两种改变条件的方式。",
            "insight": {
                "discovery": "固定一个量时，结构变化仍会影响结果。",
                "known": left["回答节选"],
                "added": "对照另一侧：" + right["回答节选"],
                "limit": "其他条件必须稳定。",
                "verify": "保持其余条件不变，每次只改变一项，预测结果后再核对。",
                "source_ids": [left["回答编号"], right["回答编号"]],
            },
        }, ensure_ascii=False)


def watch_report() -> ReportModel:
    llm = ReportModel()
    app.dependency_overrides[get_llm_client] = lambda: llm
    return llm


async def report_body(client, region: str, left: str, right: str | None = None, *, second: bool = False) -> dict:
    """在现有区域里产生一对确实提交过的问答。后续报告换一对新材料，不能重复使用旧机会。"""
    ids = await report_pair(client, left, right, second=second)
    return await report_consent(client, region, ids, second=second)


async def report_pair(client, left: str, right: str | None = None, *, second: bool = False) -> list[str]:
    previous = app.dependency_overrides[get_llm_client]
    ids = []
    try:
        for node_id, (question, answer) in zip((left, right or left), _PAIRS[int(second)]):
            model = FakeLLMClient(response=answer, chunk_delay=0)
            app.dependency_overrides[get_llm_client] = lambda: model
            saved = await ask(client, node_id, question)
            assert saved["content"] == answer
            ids.append(saved["id"])
    finally:
        app.dependency_overrides[get_llm_client] = previous
    return ids


async def report_consent(client, region: str, ids: list[str], *, second: bool = False) -> dict:
    preview = await call(client, "GET", f"/regions/{region}/analysis/bigbang/opportunity")
    offer = preview["opportunity"]
    assert offer and offer["fits"] and not offer["hasStudy"]
    assert [e["messageId"] for e in offer["evidence"]] == ids
    assert [e["问题"] for e in offer["data"]["先后两侧"]] == [q for q, _ in _PAIRS[int(second)]]
    settings = await call(client, "GET", "/settings/model?includeVersion=true")
    return {"requestId": new_id(), "modelVersion": settings["version"], "opportunity": offer["token"],
            "includeStudy": False}


async def saved_report(client, region: str, body: dict) -> dict:
    url = f"/api/v1/regions/{region}/analysis/bigbang"
    previous = app.dependency_overrides[get_llm_client]
    model = watch_report()
    try:
        result = await client.post(url, json=body)
        assert "event: report" in result.text and len(model.seen) == 1, result.text
        return (await client.get(url)).json()
    finally:
        app.dependency_overrides[get_llm_client] = previous
