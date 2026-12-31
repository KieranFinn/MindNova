"""手动证据绑定到原文字符和消息版本，不能在重读时扩大为整段。"""

import pytest

from domain.evidence import content_revision
from tests.legacy_graph import legacy_graph_client as client
from tests.http_helpers import ask, new_region
from tests.test_relations_api import find, root
from tests.test_semantic_api import endpoint, execute, rid

FIRST = "🌱" + "前文无关，" * 90 + "同一句。断行\n同一句。句末仍有其他材料"
SECOND = "前段，挑这一段，后段"


async def pair(client):
    region = await new_region(client, "证据定位")
    a = region["rootNodeId"]
    await ask(client, a, FIRST)
    b = await root(client, region, "对照", SECOND)
    left, right = [(await client.get(f"/api/v1/nodes/{key}/messages")).json()[0] for key in (a, b)]
    return region, {
        "focusId": a, "otherId": b, "fromMessageId": left["id"], "toMessageId": right["id"],
        "fromSpan": span(FIRST, "同一句"), "toSpan": span(SECOND, "挑这一段"),
    }


def span(text, value):
    start = text.rindex(value)
    return {"start": start, "end": start + len(value), "revision": content_revision(text)}


def check_proofs(item, body):
    for side, title in [("from", "同一句"), ("to", "挑这一段")]:
        proof, = item["evidence"][side]
        assert proof["quote"] == title
        assert proof["messageId"] == body[f"{side}MessageId"]
        assert all(proof[field] == value for field, value in body[f"{side}Span"].items())


async def test_message_revision_and_exact_selection_survive_save_restore_and_reload(client):
    region, body = await pair(client)
    messages = (await client.get(f"/api/v1/nodes/{body['focusId']}/messages")).json()
    assert messages[0]["revision"] == content_revision(messages[0]["content"])
    preview = await find(client, region["id"], **body)
    item, = preview["items"]
    check_proofs(item, body)
    path = endpoint(region)
    reference = {"draftId": preview["draftId"], "proposalId": item["id"]}
    await client.post(path + "/dismissals", json=reference | {"requestId": rid()})
    hidden, = (await client.get(path + "/dismissals")).json()
    assert {p["quote"] for pair in hidden["evidence"].values() for p in pair} == {"同一句", "挑这一段"}
    save = reference | {"requestId": rid(), "fromId": body["focusId"], "toId": body["otherId"],
                        "kind": "application", "reason": "两端明确指定了应用范围"}
    saved = (await client.post(path, json=save)).json()
    check_proofs(saved, body)
    assert (await client.get(path + "/dismissals")).json() == []
    saved_again, = (await client.get(path)).json()
    check_proofs(saved_again, body)


@pytest.mark.parametrize("bad", [
    {"start": -1}, {"start": False}, {"start": 2, "end": 2}, {"start": 0, "end": 401},
    {"start": 999, "end": 1000}, {"revision": "bad"}, {"end": "8"},
    {"start": FIRST.index("\n"), "end": FIRST.index("\n") + 1}, {"quote": "替换文字"},
])
async def test_explicit_selection_rejects_invalid_bounds_and_text(client, bad):
    region, body = await pair(client)
    body["fromSpan"].update(bad)
    await find(client, region["id"], status=422, **body)


async def test_explicit_selection_requires_endpoint_message_and_current_version(client):
    region, body = await pair(client)
    for key in ("fromMessageId", "toMessageId", "focusId", "otherId"):
        await find(client, region["id"], status=422, **{k: v for k, v in body.items() if k != key})
    await execute("UPDATE messages SET content = :new WHERE id = :id", new=FIRST + "新增", id=body["fromMessageId"])
    stale = await find(client, region["id"], status=409, **body)
    assert stale["detail"]["code"] == "evidence_changed"


async def test_model_judgment_receives_only_selected_spans_even_after_restoring_draft(client):
    import json
    from tests.test_model_profiles import put, route
    from tests.test_profile_connections import Provider
    from tests.test_relation_judge import label, response

    region, body = await pair(client)
    path = endpoint(region)
    preview = await find(client, region["id"], **body)
    item, = preview["items"]
    async with Provider() as provider:
        assert (await put(client, "judge", baseUrl=provider.url)).status_code == 200
        assert (await route(client, 1, relation="judge")).status_code == 200
        provider.reply = provider.structured = json.dumps(response(label("application")))
        request = {
            "draftId": preview["draftId"], "proposalIds": [item["id"]], "requestId": rid(),
            "modelProfileId": "judge", "expectedVersion": 2, "maxCalls": 1,
        }
        result = await client.post(path + "/analyze", json=request)
        assert result.status_code == 200, result.text
        judged = result.json()
        model_input = json.loads(provider.calls[0][2]["messages"][1]["content"])["pairs"][0]
        assert model_input["left"] == [{"id": "p1l1", "quote": "同一句"}]
        assert model_input["right"] == [{"id": "p1r1", "quote": "挑这一段"}]
        suggestion, = judged["items"][0]["relations"]
        check_proofs(suggestion, body)
        save = {k: v for k, v in suggestion.items() if k not in ("evidence", "strength")}
        save.update(draftId=judged["draftId"], requestId=rid())
        saved = (await client.post(path, json=save)).json()
        assert saved["method"] == "model-v1"
        check_proofs(saved, body)
        check_proofs((await client.get(path)).json()[0], body)
        assert len(provider.calls) == 1


async def test_upgrade_an_existing_evidence_table_preserves_old_rows(tmp_path):
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine
    from infra.db import Base
    from infra.upgrade import upgrade_existing_tables

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'spans.db'}")
    try:
        async with engine.begin() as db:
            await db.run_sync(Base.metadata.create_all)
            await db.execute(text("ALTER TABLE relation_evidence DROP COLUMN exact"))
            await db.execute(text(
                "INSERT INTO relation_evidence (relation_id,side,ordinal,message_id,start,end,revision) "
                "VALUES ('r','from',0,'m',7,10,'rev')"
            ))
            for _ in range(2):
                await upgrade_existing_tables(db)
            stored = (await db.execute(text("SELECT message_id,start,end,revision,exact FROM relation_evidence"))).one()
            assert tuple(stored) == ("m", 7, 10, "rev", 0)
    finally:
        await engine.dispose()
