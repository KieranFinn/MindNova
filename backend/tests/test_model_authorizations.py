"""C02 与融合都需要模型收件方和所选资料保持一致。测试只使用独立设置及离线替身。"""

import pytest

from tests.bigbang_helpers import report_consent, report_pair, watch_report
from tests.http_helpers import ask, new_region
from tests.merge_helpers import call, everything, forbid, new_id, pick, two, watch
from tests.merge_helpers import preview as merge_preview
from tests.test_capsule_references import QUESTION, prepare, preview, select, submit
from tests.test_model_profiles import put, route


async def accounts(client):
    for version, (key, label) in enumerate([("first", "账号甲"), ("second", "账号乙")]):
        saved = await put(client, key, version=version, name=label, apiKey=f"fixture-{key}")
        assert saved.status_code == 200
    assert (await route(client, 2, chat="first")).status_code == 200


async def change_account(client, edit):
    if edit:
        changed = await put(client, "first", version=3, name="账号甲", apiKey="fixture-other")
    else:
        changed = await route(client, 3, chat="second")
    assert changed.status_code == 200


@pytest.mark.parametrize("edit", [False, True], ids=["same-model-other-profile", "new-credential"])
@pytest.mark.parametrize("starting", [False, True], ids=["existing", "new"])
async def test_reference_grants_are_invalidated_on_account_changes(client, edit, starting):
    source, cards, existing, _ = await prepare(client)
    await accounts(client)
    forbid("上个账号的授权不能发到另一个账号")
    node = new_id() if starting else existing
    first = await preview(client, node, source, starting=starting)
    assert first["profileName"] == "账号甲" and first["remote"] and "fixture-" not in str(first)
    chosen = select(first, cards[0])
    await change_account(client, edit)
    before = await everything()
    result = await call(client, "POST", f"/nodes/{node}/context/estimate", 409, question=QUESTION, starting=starting, **chosen)
    assert result["detail"]["code"] == "references_changed"
    if starting:
        denied = await call(client, "POST", "/capsules", 409, id=node, title="首问", question=QUESTION, **chosen)
    else:
        response = await submit(client, node, **chosen)
        assert response.status_code == 409
        denied = response.json()
    assert denied["detail"]["code"] == "references_changed"
    assert await everything() == before

    fresh = await preview(client, node, source, starting=starting)
    assert fresh["recipient"] == first["recipient"] and "fixture-" not in str(fresh)
    assert fresh["profileName"] == ("账号甲" if edit else "账号乙")
    consent = select(fresh, cards[0])
    if starting:
        await call(client, "POST", "/capsules", id=node, title="首问", question=QUESTION, **consent)
    model = watch()
    assert "event: done" in (await submit(client, node, **consent)).text
    assert len(model.seen) == 1 and "梯度卡甲" in model.seen[0]


@pytest.mark.parametrize("edit", [False, True], ids=["same-model-other-profile", "new-credential"])
async def test_merge_cannot_distill_or_apply_under_a_different_account(client, edit):
    region, a, b = await two(client)
    await accounts(client)
    first = await merge_preview(client, region, a, b)
    assert first["recipient"] == {
        "profileName": "账号甲", "label": "model-b · https://second.example",
        "remote": True, "offline": False, "ready": True,
    }
    assert "fixture-" not in str(first) and "/v1" not in str(first)
    request = {"mode": "model", "previousDraftId": first["draftId"], "requestId": new_id()}
    model = watch()
    distilled = await merge_preview(client, region, a, b, **request)
    assert distilled["recipient"] == first["recipient"] and len(model.seen) == 1
    forbid("换了账号只能取回旧结果，提炼和融合都要重新确认")
    await change_account(client, edit)
    before = await everything()
    assert await merge_preview(client, region, a, b, **request) == distilled
    denied = await merge_preview(client, region, a, b, 409, **(request | {"requestId": new_id()}))
    assert denied["detail"]["code"] == "profiles_changed"
    for old in (first, distilled):
        error = await call(
            client, "POST", f"/regions/{region}/merges/apply", 409, id=new_id(), nodeId=new_id(),
            draftId=old["draftId"], selectedIds=["a1", "b1"],
        )
        assert error["detail"]["code"] == "profiles_changed"
    assert await everything() == before
    fresh = await merge_preview(client, region, a, b)
    assert fresh["recipient"]["profileName"] == ("账号甲" if edit else "账号乙")
    model = watch()
    await call(
        client, "POST", f"/regions/{region}/merges/apply", id=new_id(), nodeId=new_id(),
        draftId=fresh["draftId"], selectedIds=pick(fresh, "步长", "梯度噪声"),
    )
    assert len(model.seen) == 1


async def test_distillation_requires_the_same_two_conversations_and_revision(client):
    region, a, b = await two(client)
    draft = await merge_preview(client, region, a, b)
    args = {"mode": "model", "previousDraftId": draft["draftId"]}
    forbid("不能调换材料或重复勾选")
    await merge_preview(client, region, b, a, 409, **args)
    await call(
        client, "POST", f"/regions/{region}/merges/apply", 422, id=new_id(), nodeId=new_id(),
        draftId=draft["draftId"], selectedIds=["a1", "b1", "a1"],
    )
    watch()
    await ask(client, a, "预览后又聊了几句")
    forbid("预览没看到的新材料不能发出")
    await merge_preview(client, region, a, b, 409, **args)


async def test_older_window_cannot_send_under_a_new_account_but_can_recover_completed_results(client):
    region = await new_region(client, "旧窗口")
    node = region["rootNodeId"]
    ids = await report_pair(client, node)
    ticket = {"requestId": new_id(), "modelVersion": 0}
    assert "event: done" in (await submit(client, node, **ticket)).text
    answer = (await call(client, "GET", f"/nodes/{node}/messages"))[-1]
    abstract = f"/regions/{region['id']}/abstract"
    report = f"/api/v1/regions/{region['id']}/analysis/bigbang"
    requests = [(abstract, {})] + [
        (f"/nodes/{node}/{task}", {"messageId": answer["id"]}) for task in ("knowledge", "follow-ups")
    ]
    completed = []
    for path, more in requests:
        body = {"requestId": new_id(), "modelVersion": 0, **more}
        previous = await call(client, "POST", path, **body)
        completed.append((path, body, previous))
    report_body = await report_consent(client, region["id"], ids)
    assert report_body["modelVersion"] == 0
    watch_report()
    result = await client.post(report, json=report_body)
    assert "event: report" in result.text

    await accounts(client)
    forbid("旧窗口未更新呈现模型前不得发送正文，也不得自动摘要")
    before = await everything()
    assert "event: done" in (await submit(client, node, **ticket)).text
    denied = await submit(client, node, requestId=new_id(), modelVersion=0)
    assert denied.status_code == 409 and denied.json()["detail"]["code"] == "profiles_changed"
    for path, body, previous in completed:
        assert await call(client, "POST", path, **body) == previous
        blocked = await call(client, "POST", path, 409, **(body | {"requestId": new_id()}))
        assert blocked["detail"]["code"] == "profiles_changed"
    assert (await client.post(report, json=report_body)).text == result.text
    rejected = await client.post(report, json={**report_body, "requestId": new_id()})
    assert "event: error" in rejected.text and "profiles_changed" in rejected.text
    assert await everything() == before

    model = watch()
    refreshed = (await client.get("/api/v1/settings/model?includeVersion=true")).json()
    assert refreshed["profileName"] == "账号甲" and refreshed["version"] == 3
    assert "event: done" in (await submit(client, node, modelVersion=refreshed["version"])).text
    assert len(model.seen) == 1
