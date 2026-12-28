"""P01：图示先预览再生成，支持四种图示，导出文件在断网时仍可读。"""

import asyncio
import json
import uuid
from dataclasses import replace
from urllib.parse import unquote

import pytest
from sqlalchemy import text

from app.deps import get_diagram_client, get_model_profiles
from app.main import app
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from infra.db import get_db
from tests.http_helpers import ask, new_region, post_and_hang_up
from tests.test_relations_api import everything


TEXT = "1. 固定批次\n2. 调整步长\n3. 观察损失"
KINDS = ("flow", "hierarchy", "comparison", "relation")


def key():
    return str(uuid.uuid4())


async def setup(client, content=TEXT):
    region = await new_region(client, "训练排查")
    node = region["rootNodeId"]
    await ask(client, node, content)
    return region, node, f"/api/v1/nodes/{node}/diagrams"


async def preview(client, path, **body):
    response = await client.post(path + "/preview", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def order(draft, mode="local", kind=None):
    item = draft["items"][0]
    return {
        "draftId": draft["draftId"], "candidateId": item["id"], "requestId": key(),
        "mode": mode, "type": kind or item["type"],
    }


async def generate(client, path, req):
    response = await client.post(path, json=req)
    assert response.status_code == 200, response.text
    return response.json()


async def test_preview_is_read_only_and_does_not_contact_model(client):
    region, node, path = await setup(client)
    before = await everything()
    draft = await preview(client, path)
    assert draft["model"]["available"] is False and draft["model"]["maxCalls"] == 0
    item = draft["items"][0]
    assert item["type"] == "flow" and item["sources"][0]["text"] == TEXT
    assert await everything() == before and (await client.get(path)).json() == []
    assert (await client.post(path, json={**order(draft), "candidateId": "fake"})).status_code == 422
    assert not (await everything())["diagrams"]


@pytest.mark.parametrize("kind", KINDS)
async def test_four_kinds_and_one_self_contained_export(client, kind):
    region, node, path = await setup(client)
    draft = await preview(client, path)
    req = order(draft, kind=kind)
    row = await generate(client, path, req)
    assert row["nodeId"] == node
    assert row["spec"]["type"] == kind and row["spec"]["version"] == 1
    assert len(row["spec"]["items"]) >= 2
    assert (await client.get(path)).json() == [row]
    assert (await client.get(f"{path}/{row['id']}")).json() == row
    assert await generate(client, path, req) == row
    timeline = (await client.get(f"/api/v1/regions/{region['id']}/timeline")).json()
    assert [s["kind"] for s in timeline] == ["start", "sent", "ask", "diagram"]
    assert not timeline[-1]["inferred"]
    assert timeline[-1]["data"] == {"diagram": row["id"], "template": kind}
    result = await client.get(f"/api/v1/diagrams/{row['id']}/export")
    assert result.status_code == 200 and "text/html" in result.headers["content-type"]
    assert unquote(result.headers["content-disposition"]).endswith(".html")
    html = result.content.decode("utf-8")
    assert ("<table" if kind == "comparison" else "<svg") in html
    assert "观察损失" in html and "<script" not in html and "default-src 'none'" in html
    assert all(hidden not in html for hidden in [region["id"], node, row["id"], req["requestId"], *draft["items"][0]["messageIds"]])
    assert (await client.get(f"/api/v1/diagrams/{row['id']}/export")).content == result.content


async def test_reject_foreign_unpaired_and_stale_sources(client):
    _, node, path = await setup(client)
    other, foreign, elsewhere = await setup(client)
    other_message = (await client.get(f"/api/v1/nodes/{foreign}/messages")).json()[0]
    assert (await client.post(path + "/preview", json={"messageIds": [other_message["id"]]})).status_code == 422
    message = (await client.get(f"/api/v1/nodes/{node}/messages")).json()[0]
    wrong = {"selection": {"messageId": message["id"], "text": "假的原文"}}
    assert (await client.post(path + "/preview", json=wrong)).status_code == 422
    draft = await preview(client, path)
    assert (await client.post(elsewhere, json=order(draft))).status_code == 409
    async for db in app.dependency_overrides[get_db]():
        await db.execute(text("UPDATE messages SET content = '改动' WHERE id = :id"), {"id": message["id"]})
        await db.commit()
    assert (await client.post(path, json=order(draft))).status_code == 409
    assert not (await everything())["diagrams"]


async def test_no_empty_generation_and_no_temporary_capsules(client):
    _, _, path = await setup(client, "好")
    assert not (await preview(client, path))["items"]
    capsule = (await client.post("/api/v1/capsules", json={"title": "灵感"})).json()["id"]
    response = await client.post(f"/api/v1/nodes/{capsule}/diagrams/preview", json={})
    assert response.status_code == 422


async def test_deletion_and_changes_invalidate_sources(client):
    region, node, path = await setup(client)
    draft = await preview(client, path)
    saved = await generate(client, path, order(draft))
    async for db in app.dependency_overrides[get_db]():
        await db.execute(text("UPDATE messages SET status='interrupted' WHERE node_id=:id"), {"id": node})
        await db.commit()
    current, = (await client.get(path)).json()
    assert not current["sources"][0]["available"]
    assert current["sources"][0]["messageId"] is None
    other = await new_region(client, "另一处")
    assert (await client.get(f"/api/v1/nodes/{other['rootNodeId']}/diagrams/{saved['id']}")).status_code == 404
    assert (await client.delete(f"/api/v1/regions/{region['id']}")).status_code == 200
    assert (await client.get(f"{path}/{saved['id']}")).status_code == 404
    assert (await client.get(f"/api/v1/diagrams/{saved['id']}/export")).status_code == 404
    assert not (await everything())["diagrams"]


async def test_redraw_uses_original_span_after_new_chat_and_rejects_lost_source(client):
    private = "范围外的文字"
    _, node, path = await setup(client, f"🌱 {private}\n{TEXT}\n{private}")
    source = (await client.get(f"/api/v1/nodes/{node}/messages")).json()[0]
    draft = await preview(client, path, selection={"messageId": source["id"], "text": TEXT})
    saved = await generate(client, path, order(draft))
    position, = saved["sources"]
    assert source["content"][position["start"]:position["end"]] == TEXT
    await ask(client, node, "1. 额外步骤\n2. 后续步骤")
    again = await preview(client, path, diagramId=saved["id"])
    assert again["items"][0]["sources"][0]["text"] == TEXT
    assert again["draftId"] != draft["draftId"]
    chart = await generate(client, path, order(again, kind="comparison"))
    assert chart["sources"] == saved["sources"]
    assert chart["id"] != saved["id"] and chart["spec"]["type"] == "comparison"
    assert private not in json.dumps(chart, ensure_ascii=False)
    _, _, foreign = await setup(client)
    assert (await client.post(foreign + "/preview", json={"diagramId": saved["id"]})).status_code == 404
    mix = {"diagramId": saved["id"], "messageIds": [source["id"]]}
    assert (await client.post(path + "/preview", json=mix)).status_code == 422
    async for db in app.dependency_overrides[get_db]():
        await db.execute(text("UPDATE messages SET content='另一段' WHERE id=:key"), {"key": source["id"]})
        await db.commit()
    assert (await client.post(path + "/preview", json={"diagramId": saved["id"]})).status_code == 409
    invalid, = (await client.get(f"{path}/{saved['id']}")).json()["sources"]
    assert not invalid["available"] and invalid["start"] is None and invalid["end"] is None


def mock_profile():
    profiles = ModelProfiles.single(ModelSettings("openai", "diagram-test", "http://127.0.0.1:12000"))
    app.dependency_overrides[get_model_profiles] = lambda: profiles
    return profiles


class Controlled:
    def __init__(self):
        self.calls = []
        self.spec = {
            "version": 1, "type": "flow", "title": '步骤 <x> & "引号"',
            "items": [{"id": "a", "label": "<script>不可执行</script>", "refs": ["m1"]},
                      {"id": "b", "label": "结束", "refs": ["m1"]}],
            "edges": [{"from": "a", "to": "b", "label": "</text><img src=x>"}],
        }

    async def chat_stream(self, messages, json_output=False):
        assert json_output
        self.calls.append(messages)
        yield json.dumps(self.spec, ensure_ascii=False)


async def test_only_confirmed_selection_is_sent_once_and_export_is_inert(client):
    _, node, path = await setup(client, f"未选中的私有文字\n{TEXT}\n另一段原话")
    message = (await client.get(f"/api/v1/nodes/{node}/messages")).json()[0]
    mock_profile()
    model = Controlled()
    app.dependency_overrides[get_diagram_client] = lambda: model
    draft = await preview(client, path, selection={"messageId": message["id"], "text": TEXT})
    assert draft["model"]["maxCalls"] == 1 and not model.calls
    req = order(draft, "model")
    saved = await generate(client, path, req)
    assert await generate(client, path, req) == saved and len(model.calls) == 1
    prompt = model.calls[0][-1]["content"]
    assert "调整步长" in prompt and "私有文字" not in prompt and "另一段原话" not in prompt
    assert message["id"] not in prompt and node not in prompt
    html = (await client.get(f"/api/v1/diagrams/{saved['id']}/export")).text
    assert "&lt;script&gt;" in html and "<script" not in html
    assert "&lt;img" in html and "<img" not in html
    assert "私有文字" not in html and "调整步长" not in html
    model.spec["items"][0]["refs"] = ["unknown"]
    assert (await client.post(path, json=order(draft, "model"))).status_code == 502
    assert len(model.calls) == 2
    assert (await client.get(path)).json() == [saved]


async def test_changed_model_needs_new_confirmation_no_automatic_call(client):
    _, _, path = await setup(client)
    profile = mock_profile()
    model = Controlled()
    app.dependency_overrides[get_diagram_client] = lambda: model
    draft = await preview(client, path)
    app.dependency_overrides[get_model_profiles] = lambda: replace(profile, version=3)
    assert (await client.post(path, json=order(draft, "model"))).status_code == 409
    assert not model.calls


@pytest.mark.parametrize("disconnect", [True, False], ids=["离开页面", "主动停止"])
async def test_interruption_stops_work_and_keeps_previous_diagram(client, disconnect):
    region, _, path = await setup(client)
    started = asyncio.Event()
    stopped = asyncio.Event()

    class Waiting(Controlled):
        async def chat_stream(self, messages, json_output=False):
            self.calls.append(messages)
            started.set()
            try:
                await asyncio.Event().wait()
                yield ""
            finally:
                stopped.set()

    mock_profile()
    model = Waiting()
    app.dependency_overrides[get_diagram_client] = lambda: model
    draft = await preview(client, path)
    saved = await generate(client, path, order(draft))
    req = order(draft, "model")
    operation = "/api/v1/operations/" + req["requestId"]
    if disconnect:
        await post_and_hang_up(path, req, started)
    else:
        pending = asyncio.create_task(client.post(path, json=req))
        await asyncio.wait_for(started.wait(), timeout=2)
        assert (await client.post(path, json=req)).status_code == 409
        assert (await client.post(operation + "/cancel")).json()["state"] == "cancelled"
        assert (await asyncio.wait_for(pending, timeout=2)).status_code == 409
    await asyncio.wait_for(stopped.wait(), timeout=1)
    assert (await client.get(operation)).json()["state"] == "cancelled"
    assert (await client.get(path)).json() == [saved] and len(model.calls) == 1
    history = (await client.get(f"/api/v1/regions/{region['id']}/timeline")).json()
    assert [entry["kind"] for entry in history] == ["start", "sent", "ask", "diagram"]
    app.dependency_overrides[get_diagram_client] = lambda: Controlled()
    restored = await generate(client, path, req)
    assert await generate(client, path, req) == restored
    assert len((await client.get(path)).json()) == 2


async def test_save_failure_rolls_back_history_and_operation(client, monkeypatch):
    from infra.repositories.diagrams import DiagramRepository

    _, _, path = await setup(client)
    draft = await preview(client, path)
    initial = await everything()
    save = DiagramRepository.save

    async def fail(self, diagram):
        await save(self, diagram)
        raise ValueError("模拟本机写入失败")

    monkeypatch.setattr(DiagramRepository, "save", fail)
    assert (await client.post(path, json=order(draft))).status_code == 422
    assert await everything() == initial


async def test_long_message_shows_which_part_is_used_before_confirmation(client):
    _, node, path = await setup(client, TEXT + "资料" * 2400 + "范围以外")
    key = (await client.get(f"/api/v1/nodes/{node}/messages")).json()[0]["id"]
    draft = await preview(client, path, messageIds=[key])
    fragment, = draft["items"][0]["sources"]
    assert fragment["truncated"] and len(fragment["text"]) == 4800
    assert "范围以外" not in fragment["text"]
    partial = await preview(client, path, selection={"messageId": key, "text": TEXT})
    assert not partial["items"][0]["sources"][0]["truncated"]


@pytest.mark.parametrize("bad", [
    {"version": 2}, {"version": True}, {"type": "html"}, {"html": "unsafe"},
    {"edges": [{"from": "b", "to": "c"}]}, {"edges": [{"from": "b", "to": "b"}]},
    {"edges": [{"from": "a", "to": "b"}, {"from": "b", "to": "a"}]},
    {"items": [{"id": "a", "label": "ok", "refs": ["m1"]}] * 2},
    {"items": [{"id": "a", "label": "ok", "refs": ["m1"], "onclick": ""}, {"id": "b", "label": "ok", "refs": ["m1"]}]},
    {"items": [{"id": f"p{index}", "label": str(index), "refs": ["m1"]} for index in range(50)]},
    {"title": "长" * 10000}, {"items": [None, None]},
])
def test_invalid_model_output_is_never_drawn(bad):
    from domain.diagrams import validate_spec
    with pytest.raises(ValueError):
        validate_spec(Controlled().spec | bad, "flow", {"m1"})
