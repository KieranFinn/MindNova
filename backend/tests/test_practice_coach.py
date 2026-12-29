"""临时数据库与可控的两条推理通道。既验证出站内容，也验证迟到结果和连续作答。"""
import asyncio
import json
from dataclasses import replace
from uuid import uuid4

from app.deps_study import get_embedded_intent
from app.main import app
from domain.practice import INITIAL, MAX_ITEMS, build_deck
from domain.practice_coach import arrange, request_for, targets
from domain.practice_queue import can_supply, extend
from infra.repositories.practice import _read
from services.answer_practice import Refill
from tests.test_continuous_practice import _deck, _next, _question, _raw
from tests.test_intent import Model, start, use_model


def questions(first, count):
    return {"title": "核心判据", "items": [_question(i) for i in range(first, first+count)]}


def test_local_plan_keeps_the_visible_prefix_and_binds_to_the_same_attempt():
    row = _next(_next(_deck(), "hint"))
    raw = request_for(row)(1)
    assert raw["mode"] == "practice" and row.id not in raw["user"]
    assert "有提示答对" in raw["user"] and "复验" in raw["user"]
    raw_extra = questions(8, 3)
    _, items = build_deck(raw_extra, (), row.id, offset=5, batch=3)
    after = extend(row, items)
    plan = {"focus": 1, "direction": "复验", "next": 3}
    result = arrange(row, after, plan)
    assert row.order == [0, 1, 3, 2, 4]  # 提示后答对，原规则已把同判据延后一题。
    assert result.order == [0, 1, 4, 3, 2, 5, 6, 7]
    assert result.revision == row.revision and result.rounds == row.rounds
    assert result.items == after.items and _read(_raw(result)) == result
    assert targets(result, True) == [{"concept": row.items[0]["topic"], "direction": "复验"}]
    assert targets(result, False)[0]["direction"] == "变式"
    later = _next(row)
    assert arrange(row, later, plan) == later
    assert arrange(row, after, {"focus": True, "direction": "泄露原文", "next": 4}) == after
    assert targets(replace(result, disputed=[0]), True) == []
    previous = _raw(row)
    old = json.loads(previous.rounds)
    del old["advice"], old["suppliedAt"]
    previous.rounds = json.dumps(old)
    assert _read(previous) == row


def test_supply_has_a_watermark_and_breaks_on_repeated_difficulty():
    row = _deck()
    assert not can_supply(row, 8)
    for _ in range(3):
        row = _next(row, correct=False)
    assert not can_supply(row, 8)
    row = _next(row)
    assert can_supply(row, 3)
    assert not can_supply(replace(row, supplied_at=row.cursor), 8)
    assert not Refill(len(row.items), row.revision, False, 2, 3).allowed(row)
    assert not Refill(len(row.items), row.revision, True, 2, 9).allowed(row)
    assert not can_supply(replace(row, legacy=True), 8)


class Local:
    def __init__(self):
        self.seen = []
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()

    def check(self, revision):
        assert revision == "a"*32

    async def practice(self, request, revision, memory_gb, idle_seconds):
        self.check(revision)
        assert memory_gb == 3 and idle_seconds == 60
        self.seen.append(json.loads(request(1)["user"]))
        self.started.set()
        await self.release.wait()
        return {"focus": 1, "direction": "变式", "next": 3}


async def begin(client):
    node, body = await start(client)
    body.pop("mode")
    route = f"/api/v1/nodes/{node}/practices"
    model = Model(questions(0, INITIAL))
    use_model(model)
    response = await client.post(route, json=body)
    assert response.status_code == 200, response.text
    return route, body, response.json(), model


def endpoint(route, row):
    return f"{route}/{row['id']}"


async def pick(client, route, body, row):
    item = row["items"][row["orders"][0][row["cursor"]]]
    data = dict(kind="pick", regionId=body["regionId"], revision=row["revision"], requestId=str(uuid4()),
                questionId=item["id"], optionId=item["options"][item["correct"]]["id"])
    response = await client.put(endpoint(route, row), json=data)
    assert response.status_code == 200, response.text
    return response.json()


def local_request(body, row):
    return dict(regionId=body["regionId"], revision=row["revision"], localRevision="a"*32,
                memoryGb=3, idleSeconds=60)


def more(body, row, size=4):
    return dict(**{**body, "requestId": str(uuid4())}, previousId=row["id"],
                refill=dict(scope="continuous", automatic=True, revision=row["revision"],
                            count=len(row["items"]), lead=4, batch=size, coached=True))


async def test_real_progress_coach_and_two_batches_are_isolated_and_idempotent(client):
    route, body, row, model = await begin(client)
    local = Local()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    here = endpoint(route, row)
    url = here + "/coach"
    assert (await client.post(route, json=more(body, row))).status_code == 409
    row = await pick(client, route, body, row)
    request = local_request(body, row)
    assert (await client.post(url, json={**request, "regionId": str(uuid4())})).status_code == 404
    assert (await client.post(url, json={**request, "raw": "不能带入其他材料"})).status_code == 422
    assert not local.seen
    assert (await client.post(url, json=request)).json() == {"applied": True}
    assert (await client.post(url, json=request)).json() == {"applied": False}
    assert len(local.seen) == len(model.calls) == 1
    fresh = (await client.get(here, params={"regionId": body["regionId"]})).json()
    assert fresh["orders"][0] == [0, 1, 4, 2, 3] and fresh["revision"] == row["revision"]
    assert "advice" not in fresh
    model.reply = questions(10, 4)
    payload = more(body, row)
    for _ in range(2):
        response = await client.post(route, json=payload)
        assert response.status_code == 200, response.text
        saved = response.json()
        assert saved["cursor"] == 1 and saved["orders"][0] == [0, 1, 4, 2, 3, 5, 6, 7, 8]
    assert len(model.calls) == 2
    prompt, sent = model.calls[-1]
    assert "给出 4 道" in prompt and sent["focus"] == [{"concept": row["items"][0]["topic"], "direction": "变式"}]
    assert set(sent) == {"history", "target", "topics", "avoid", "focus"}
    assert all(item["id"] not in str(sent) for item in row["items"])
    assert (await client.post(route, json=more(body, saved))).status_code == 409
    assert (await client.post(route, json=more(body, row))).status_code == 409
    assert len(model.calls) == 2
    for _ in range(4):
        saved = await pick(client, route, body, saved)
    model.reply = questions(15, 3)
    response = await client.post(route, json=more(body, saved, 3))
    assert response.status_code == 200
    assert len(response.json()["items"]) == 12 and len(model.calls) == 3


async def test_coaching_never_holds_the_writer_or_overwrites_a_new_pick(client):
    route, body, row, model = await begin(client)
    local = Local()
    local.release.clear()
    app.dependency_overrides[get_embedded_intent] = lambda: local
    row = await pick(client, route, body, row)
    task = asyncio.create_task(client.post(endpoint(route, row)+"/coach", json=local_request(body, row)))
    try:
        await asyncio.wait_for(local.started.wait(), 3)
        saved = await asyncio.wait_for(pick(client, route, body, row), 3)
    finally:
        local.release.set()
    assert (await task).json() == {"applied": False}
    fresh = (await client.get(endpoint(route, row), params={"regionId": body["regionId"]})).json()
    assert saved == fresh and len(model.calls) == 1


async def test_refill_preserves_concurrent_pick_and_rolls_to_a_new_group(client):
    route, body, row, _ = await begin(client)
    row = await pick(client, route, body, row)
    entered, release = asyncio.Event(), asyncio.Event()

    class Waiting(Model):
        async def chat_stream(self, messages, json_output=False):
            entered.set()
            await release.wait()
            yield json.dumps(self.reply)

    use_model(Waiting(questions(5, 5)))
    task = asyncio.create_task(client.post(route, json=more(body, row, 5)))
    try:
        await asyncio.wait_for(entered.wait(), 4)
        during = await asyncio.wait_for(pick(client, route, body, row), 4)
    finally:
        release.set()
    response = await task
    assert response.status_code == 200, response.text
    row = response.json()
    assert row["cursor"] == during["cursor"] and row["rounds"] == during["rounds"]
    for count in (10, 15, 20, 25, 30, MAX_ITEMS):
        assert len(row["items"]) == count
        while len(row["orders"][0])-row["cursor"] > 4:
            row = await pick(client, route, body, row)
        use_model(Model(questions(count, 2 if count==30 else 5)))
        response = await client.post(route, json=more(body, row, 5))
        assert response.status_code == 200, response.text
        old, row = row, response.json()
    assert row["id"] != old["id"] and row["number"] == 2 and row["cursor"] == 0
    assert len(row["items"]) == 5
    assert (await pick(client, route, body, old))["cursor"] == old["cursor"]+1
    assert (await client.post(route, json=more(body, old))).status_code == 409
