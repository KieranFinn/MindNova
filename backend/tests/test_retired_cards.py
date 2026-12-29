"""旧卡仅作存档。新请求不取旧卡，旧客户端不能静默丢掉引用后直接调用模型。"""
import json

import pytest

from domain.context_policy import Restrictions, Turn, permitted
from domain.datetime_utils import utc_now
from domain.message import ContextTrace, Message
from tests.http_helpers import ask, legacy_card, new_region, run_sql
from tests.merge_helpers import watch
from tests.test_capsules import URL, count, new_capsule


async def test_retired_endpoints_and_legacy_preferences_cannot_create_work(client):
    region = await new_region(client)
    root, rid = region["rootNodeId"], region["id"]
    path = "/api/v1/nodes/" + root
    await run_sql("INSERT INTO study_preferences (region_id, suggest_cards) VALUES (:r, 1)", r=rid)
    answer = await ask(client, root, "讨论图形和面积")
    await legacy_card(rid, root, answer["id"], "图形面积，绝不发送的旧版摘录")
    model = watch()
    assert (await client.post(path + "/knowledge", json={"messageId": answer["id"]})).status_code == 404
    assert (await client.get(path + "/knowledge")).status_code == 404
    assert (await client.delete(path + "/knowledge/old")).status_code == 404
    assert (await client.post(URL + "/" + root + "/references/preview", json={})).status_code == 404
    assert "suggestCards" not in (await client.get(path + "/study")).json()
    study = await client.get(path + "/knowledge/units", params={"regionId": rid})
    assert study.json()["units"] == []
    other = await new_region(client, "隔离")
    assert (await client.get(path + "/knowledge/units", params={"regionId": other["id"]})).status_code == 404
    assert not model.seen
    answer = await ask(client, root, "图形的面积怎么算？")
    assert len(model.seen) == 1 and "绝不发送的旧版摘录" not in model.seen[0]
    assert not answer["context"]["knowledgeIds"]
    assert await count("local_work") == 0 and await count("knowledge_cards") == 1
    assert (await client.delete("/api/v1/regions/" + rid)).is_success
    assert await count("knowledge_cards") == 0


async def test_legacy_reference_submission_is_rejected_before_spending(client):
    capsule = await new_capsule(client)
    payload = {"referenceDraftId": "old", "selectedIds": ["card"]}
    model = watch()
    path = "/api/v1/nodes/" + capsule["id"]
    assert (await client.post(URL, json={"title": "旧客户端", **payload})).status_code == 422
    assert (await client.post(path + "/messages", json={"content": "继续", **payload})).status_code == 422
    assert (await client.post(path + "/context/estimate", json={"question": "继续", **payload})).status_code == 422
    assert not model.seen and not (await client.get(path + "/messages")).json()


@pytest.mark.parametrize("referenced", [True, False])
async def test_only_legacy_references_require_confirmation_when_adopting(client, referenced):
    region = await new_region(client)
    node = (await new_capsule(client))["id"]
    await ask(client, node, "实验记录")
    trace = dict(own_messages=0, inherited_messages=0, summarized_nodes=[], knowledge_ids=[], figure_id="figure")
    if referenced:
        trace["reference_ids"] = ["old"]
    await run_sql("UPDATE messages SET context_trace=:t WHERE node_id=:n AND role='user'", t=json.dumps(trace), n=node)
    row, = (await client.get(URL)).json()
    assert bool(row.get("hasReferences")) == referenced
    path = f"{URL}/{node}/adopt"
    body = {"regionId": region["id"]}
    if referenced:
        blocked = await client.post(path, json=body)
        assert blocked.status_code == 409 and blocked.json()["detail"]["code"] == "references_unconfirmed"
        body["confirmReferences"] = True
    assert (await client.post(path, json=body)).status_code == 200


def test_legacy_omission_still_blocks_dependent_turns():
    def turn(name, **trace):
        question = Message("q-" + name, "n", "user", "问", utc_now())
        answer = Message(name, "n", "assistant", "答", utc_now(), context=ContextTrace(**trace))
        return Turn(0, question, answer, 0)

    turns = [turn("past", knowledge_ids=("old",)), turn("related", reference_ids=("old",)),
             turn("next", audit={"items": [{"messageId": "past"}]}), turn("unknown", knowledge_ids=("other",)),
             turn("clean", knowledge_ids=("different",), audit={"items": []})]
    visible, blocked = permitted(turns, Restrictions(items=("card:old",)), None, False, "")
    assert blocked == {"past", "related", "next", "unknown"}
    assert visible == [turns[-1]]
