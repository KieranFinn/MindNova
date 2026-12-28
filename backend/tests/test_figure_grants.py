"""生成图解的模型授权、二次讲解和原请求回执共用同一版本。"""

from dataclasses import replace
from unittest.mock import patch

import pytest

from app.deps import get_llm_client, get_model_profiles, get_settings_store
from app.main import app
from tests.http_helpers import new_region
from tests.test_figure_storage import Plans, counts, illustrate, source
from tests.test_inline_figures import figures, route


@pytest.mark.parametrize("changed_after", [0, 1, 2])
async def test_illustration_keeps_one_model_grant_through_review_lesson_and_commit(client, changed_after):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client, node, region["id"])
    plans = Plans(companion=True)
    store = app.dependency_overrides[get_settings_store]()
    original = store.load_profiles()

    def current():
        return replace(original, version=1) if len(plans.calls) >= changed_after else original

    with patch.object(store, "load_profiles", current):
        result = await illustrate(client, node, body, plans)
    assert result.status_code == 409 and result.json()["detail"]["code"] == "profiles_changed"
    message = result.json()["detail"]["message"]
    assert ("未发送" if changed_after == 0 else "已发出的请求可能计费") in message
    assert len(plans.calls) == changed_after
    assert await counts() == [0, 0, 0]
    assert await figures(client, node) == []


async def test_committed_illustration_can_be_recovered_after_changing_profiles(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client, node, region["id"])
    plans = Plans()
    saved = await illustrate(client, node, body, plans)
    assert saved.status_code == 200 and len(plans.calls) == 2
    changed = replace(app.dependency_overrides[get_settings_store]().load_profiles(), version=1)
    with patch.dict(app.dependency_overrides, {get_llm_client: lambda: plans, get_model_profiles: lambda: changed}):
        replay = await client.post(route(node) + "/illustrations", json=body)
        mismatch = await client.post(route(node) + "/illustrations", json={**body, "modelVersion": 1})
    assert replay.status_code == 200 and replay.json() == saved.json()
    assert mismatch.status_code == 409 and mismatch.json()["detail"]["code"] == "request_reused"
    assert len(plans.calls) == 2
