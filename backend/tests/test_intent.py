"""真实服务与临时数据库，只替换模型传输。问题、建议和方向数量全部由测试现场提供。"""
import asyncio
import json
from uuid import uuid4

import pytest

from app.deps import get_llm_client, get_model_profiles
from app.main import app
from domain.model_profiles import ModelProfile, ModelProfiles
from domain.model_settings import ModelSettings
from infra.llm_client import FakeLLMClient
from tests.http_helpers import ask, new_region

ROOT = "/api/v1/nodes/"
QUESTION = "我只学过平面图，怎么在现场判断光源？"
ANSWER = "先观察影子。然后比较材质，区分镜面反射和漫反射。"
COMPLETION = "能给我一个只用纸和手电筒就能试的例子吗？"


class Model:
    def __init__(self, reply):
        self.reply = reply
        self.calls = []

    async def chat_stream(self, messages, json_output=False):
        assert len(messages) == 2
        self.calls.append((messages[0]["content"], json.loads(messages[1]["content"])))
        yield self.reply if isinstance(self.reply, str) else json.dumps(self.reply, ensure_ascii=False)


def use_model(model):
    profiles = ModelProfiles.single(ModelSettings("openai", "mock", "http://127.0.0.1:1"))
    app.dependency_overrides[get_llm_client] = lambda: model
    app.dependency_overrides[get_model_profiles] = lambda: profiles


async def turn(client, node, region, q, a):
    app.dependency_overrides[get_llm_client] = lambda: FakeLLMClient(a, chunk_delay=0)
    reply = await ask(client, node, q)
    return dict(messageId=reply["id"], revision=reply["revision"], regionId=region, modelVersion=0,
                requestId=str(uuid4()), mode="chat")


async def start(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    return node, await turn(client, node, region["id"], QUESTION, ANSWER)


def request(client, node, body, **extra):
    return client.post(ROOT + node + "/intent", json={**body, **extra})


@pytest.mark.parametrize("count", [0, 1, 4, 7])
async def test_model_decides_how_many_and_receipt_is_idempotent(client, count):
    node, body = await start(client)
    items = [dict(title=f"方向 {i}", question=f"请演示第 {i} 种观察方式。") for i in range(count)]
    model = Model({"branches": items})
    use_model(model)
    before = (await client.get(ROOT + node + "/messages")).json()
    for _ in range(2):
        result = await request(client, node, body, mode="branches")
        assert result.status_code == 200, result.text
        assert result.json()["branches"] == items[:4] and result.json()["completion"] is None
    assert len(model.calls) == 1
    assert (await client.get(ROOT + node + "/messages")).json() == before
    assert (await request(client, node, body, mode="branch")).status_code == 409
    assert len(model.calls) == 1


async def test_quote_and_branch_are_independent_of_normal_completion(client):
    node, body = await start(client)
    model = Model({"completion": COMPLETION, "capsule": None})
    use_model(model)
    for mode, selection in [("chat", None), ("branch", None), ("branch", "先观察影子。")]:
        result = await request(client, node, body, mode=mode, selection=selection, requestId=str(uuid4()))
        assert result.status_code == 200, result.text
        assert result.json()["completion"] == COMPLETION and not result.json()["branches"]
        assert model.calls[-1][1]["target"] == {"question": QUESTION, "answer": ANSWER}
        assert model.calls[-1][1].get("selection") == selection
    assert len(model.calls) == 3
    assert model.calls[0][0] != model.calls[1][0]


async def test_prediction_scope_excludes_later_messages_and_unrelated_branches(client):
    root, b = await start(client)
    region = b["regionId"]
    child = (await client.post(ROOT + root + "/children", json={"title":"观察", "forkMessageId": b["messageId"]})).json()["id"]
    await turn(client, root, region, "稍后新增", "后文禁止出现")
    peer = (await client.post(ROOT + root + "/children", json={"title":"兄弟标题", "forkMessageId": b["messageId"]})).json()["id"]
    await turn(client, peer, region, "兄弟问题", "不可以带上我")
    earlier = await turn(client, child, region, "接着刚才的内容，角度要怎么改？", "角度每次改变十度。")
    await turn(client, child, region, "新问题", "时间倒流是错的")
    model = Model({"completion": COMPLETION})
    use_model(model)
    result = await request(client, child, earlier, mode="branch")
    assert result.status_code == 200, result.text
    user = json.dumps(model.calls[0][1], ensure_ascii=False)
    assert QUESTION in user and "十度" in user
    for word in [root, region, child, earlier["messageId"], "后文", "兄弟", "不可以带上我", "时间倒流"]:
        assert word not in user


@pytest.mark.parametrize("patch", [
    {"revision":"0000000000000000"}, {"modelVersion":98}, {"regionId":"fake"}, {"messageId":"missing"},
    {"mode":"chat", "selection":"先观察影子。"}, {"mode":"branch", "selection":"不属于原文的私密草稿"},
    {"mode":"branch", "draft":"不允许发送任何草稿"}, {"mode":"other"}, {"adoptionVersion": 123},
])
async def test_wrong_scope_never_reaches_model(client, patch):
    node, body = await start(client)
    model = Model({"completion": COMPLETION})
    use_model(model)
    result = await request(client, node, body, **patch)
    assert 400 <= result.status_code < 500, result.text
    assert model.calls == []


@pytest.mark.parametrize("raw", ["I refuse", {"branches": []}, {"completion": 1},
                                 {"completion": "<script>alert(1)</script>"}, {"completion": "x"*400}])
async def test_bad_answer_has_no_second_call_or_preset_question(client, raw):
    node, body = await start(client)
    model = Model(raw)
    use_model(model)
    result = await request(client, node, body)
    assert result.status_code == 502, result.text
    assert len(model.calls) == 1


async def test_dedup_and_silence_are_valid_model_decisions(client):
    node, body = await start(client)
    one = dict(title="斜面", question=COMPLETION)
    model = Model({"branches":[one, one, {**one, "title":"另一种说法"}, {"title":"只有标题"}, None]})
    use_model(model)
    result = await request(client, node, body, mode="branches")
    assert result.json()["branches"] == [one]
    model.reply = {"completion":None}
    answer = await request(client, node, body, requestId=str(uuid4()))
    assert answer.status_code == 200 and answer.json()["completion"] is None


async def test_cancel_stops_only_pending_prediction(client):
    node, body = await start(client)
    began = asyncio.Event()
    closed = asyncio.Event()

    class Slow:
        async def chat_stream(self, messages, json_output=False):
            try:
                began.set()
                await asyncio.sleep(10)
                yield "{}"
            finally:
                closed.set()

    use_model(Slow())
    pending = asyncio.create_task(request(client, node, body, mode="branches"))
    await asyncio.wait_for(began.wait(), 3)
    op = "/api/v1/operations/" + body["requestId"]
    stopped = await client.post(op + "/cancel", json={"preventStart": True})
    assert stopped.json()["state"] == "cancelled"
    await asyncio.wait_for(closed.wait(), 2)
    assert (await pending).status_code == 409
    assert (await request(client, node, body, mode="branches")).status_code == 409
    assert len((await client.get(ROOT + node + "/messages")).json()) == 2


async def test_task_assignment_routes_only_to_intent_provider(client, monkeypatch):
    node, body = await start(client)
    original = ModelProfiles.single(ModelSettings("openai", "normal", "http://127.0.0.1:1"))
    custom = ModelProfile("separate", "补全", ModelSettings("openai", "small", "http://127.0.0.1:2"),
                          capabilities=("chat",))
    profiles = ModelProfiles((*original.profiles, custom), tasks={"intent": custom.id})
    main = Model({"completion": "不应该发给普通对话"})
    dedicated = Model({"completion": COMPLETION, "title": "光与影"})
    used = []

    def stub(settings):
        used.append(settings.model)
        return dedicated

    monkeypatch.setattr("app.deps.client_for", stub)
    app.dependency_overrides[get_llm_client] = lambda: main
    app.dependency_overrides[get_model_profiles] = lambda: profiles
    result = await request(client, node, body, mode="branch")
    assert result.status_code == 200, result.text
    assert result.json()["title"] == "光与影"
    assert result.json()["completion"] == COMPLETION
    assert used == ["small"] and not main.calls and len(dedicated.calls) == 1


async def test_capsule_requires_actual_earlier_context_and_a_different_idea(client):
    node, first = await start(client)
    second = await turn(client, node, first["regionId"], "想个摄影例子", "可以试试换个时间拍。")
    idea = {"title": "户外", "question": "拍摄风景时，要怎样挑选一天中的时间？"}
    model = Model({"completion": COMPLETION, "capsule": idea})
    use_model(model)
    assert (await request(client, node, first)).json()["capsule"] is None
    assert (await request(client, node, second)).json()["capsule"] == idea
    model.reply["capsule"]["question"] = COMPLETION
    assert (await request(client, node, second, requestId=str(uuid4()))).json()["capsule"] is None
    assert len(model.calls) == 3


async def test_malformed_title_does_not_discard_first_question(client):
    node, body = await start(client)
    use_model(Model({"title": "<script>1</script>", "completion": COMPLETION}))
    result = (await request(client, node, body, mode="branch")).json()
    assert result["completion"] == COMPLETION and result["title"] is None


async def test_reject_excessive_directions_without_second_call(client):
    node, body = await start(client)
    model = Model({"branches": [{"title": str(i), "question": "这是怎么回事？"} for i in range(25)]})
    use_model(model)
    result = await request(client, node, body, mode="branches")
    assert result.status_code == 502 and len(model.calls) == 1
