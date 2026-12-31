"""正式聊天快捷设置。只用隔离文件、合成目录和本机回环服务。"""
import json
import stat

import pytest

from app import deps
from app.main import app
from infra.model_catalog import _parse
from infra.settings_store import FileModelSettingsStore
from services import chat_quick
from tests.http_helpers import ask, new_region
from tests.test_model_profiles import FAKE, KEY, ROOT, put, route, state
from tests.test_profile_connections import Provider

MODEL = f"{ROOT}/model"
OTHER = "separate-synthetic-key"
FLASH = "deepseek-v4.1-flash"
KIMI = "kimi-k3.2-flash"
URL = "https://second.example/v1"


@pytest.fixture
def reads(monkeypatch):
    calls = []
    monkeypatch.setattr(chat_quick, "_last", None)

    async def read(url, key):
        calls.append((url, key))
        data = {"data": [
            {"id": FLASH, "owned_by": "workbuddy", "reasoning_supported_efforts": ["low", "high", "max"],
             "context_length": 4096, "max_output_tokens": 2048},
            {"id": KIMI, "reasoning_supported_efforts": ["low", "medium", "high", "xhigh", "max"],
             "context_length": 8192, "max_output_tokens": 4096},
            {"id": "vector", "capabilities": ["embedding"]},
            {"id": "tiny", "context_length": 128},
            {"id": "short", "max_output_tokens": 500},
        ]}
        return _parse(json.dumps(data).encode(), key, False, url)

    monkeypatch.setattr(deps, "read_catalog", read)
    return calls


async def catalog(client, version, url=URL, **fields):
    response = await client.post(MODEL + "/catalog", json={
        "expectedVersion": version, "scope": "chat", "baseUrl": url, **fields,
    })
    assert response.status_code == 200, response.text


async def quick(client, version, profile="default", status=200, **fields):
    response = await client.put(MODEL + "/quick", json={
        "expectedVersion": version, "profileId": profile, **fields,
    })
    assert KEY not in response.text and OTHER not in response.text and "apiKey" not in response.text
    assert response.status_code == status, response.text
    return response.json()


async def test_quick_real_only_keeps_chat_guard_and_structured_tasks(client, monkeypatch, reads):
    monkeypatch.setattr(deps.settings, "mindnova_real_model_only", True)
    await quick(client, 0, status=422)
    saved = await put(client, "remote", capabilities=["chat"])
    assert saved.status_code == 200
    assert (await route(client, 1, default="remote")).status_code == 200
    # 升级前的演示模板仍能读取，快捷菜单不能重新选中它。
    await quick(client, 2, status=422)
    await catalog(client, 2)
    result = await quick(client, 2, "remote", model=KIMI, effort="high")
    assert result["chatReady"] and result["chatQuick"]["effort"] == "high"
    profiles = app.dependency_overrides[deps.get_settings_store]().load_profiles()
    assert profiles.for_task("intent").settings.model == KIMI
    assert profiles.chat.capabilities == ("chat", "structured")
    assert not profiles.chat.verified
    assert reads == [(URL, KEY)]


async def test_quick_requires_current_catalog_and_rejects_untrusted_fields(client, reads, tmp_path):
    await quick(client, 0, status=422, inputBudget=4000)
    assert (await put(client, "default")).status_code == 200
    assert (await put(client, "other", version=1, name="另一个账户", apiKey=OTHER)).status_code == 200
    path = tmp_path / "model.json"
    before = path.read_bytes()
    await catalog(client, 2, scope="template", profileId="other")
    await catalog(client, 2, apiKey=OTHER)
    assert reads == [(URL, OTHER), (URL, OTHER)]
    refused = await quick(client, 2, status=409, model=KIMI)
    assert refused["detail"]["code"] == "catalog_changed"
    await catalog(client, 2)
    await quick(client, 2, "other", status=422, model=KIMI)
    await quick(client, 2, "missing", status=404)
    await quick(client, 2, status=409, model="unlisted")
    await quick(client, 2, status=409, model=FLASH, contextWindow=99999)
    for args in (
        dict(model="vector"), dict(model="tiny"), dict(model="short"), dict(model=None),
        dict(model=FLASH, effort="medium"), dict(model=KIMI, effort="none"),
        dict(model=FLASH, inputBudget=3497), dict(inputBudget=127), dict(inputBudget=True),
        dict(model=KIMI, effort="bogus"), dict(apiKey=OTHER), dict(baseUrl="https://other.example"),
    ):
        await quick(client, 2, status=422, **args)
    assert path.read_bytes() == before
    assert reads[-1] == (URL, KEY) and len(reads) == 3
    saved = await quick(client, 2, model=FLASH, contextWindow=4096, inputBudget=3496, effort="none")
    assert saved["chatQuick"]["inputBudget"] == 3496
    stale = await quick(client, 2, status=409, inputBudget=None)
    assert stale["detail"]["code"] == "profiles_changed"
    assert (await state(client))["version"] == 3


async def test_quick_model_memory_and_account_isolation(client, reads, tmp_path):
    assert (await put(client, "default", inputBudget=6000)).status_code == 200
    assert (await put(client, "other", version=1, name="相同地址", apiKey=OTHER)).status_code == 200
    assert (await route(client, 2, diagram="default", summary="other")).status_code == 200
    await catalog(client, 3)
    first = await quick(client, 3, model=FLASH, effort="none", inputBudget=2000)
    assert first["chatQuick"]["defaultBudget"] == 4096 - 600
    await catalog(client, 4)
    await quick(client, 4, model=KIMI, effort="xhigh", inputBudget=7000)
    other = await quick(client, 5, "other")
    assert other["chatQuick"] == {"profileId": "other", "defaultBudget": 3400, "outputLimit": 600}
    assert other["model"] == "model-b"
    await quick(client, 6, "other", status=409, model=KIMI)
    await catalog(client, 6)
    await quick(client, 6, "other", model=KIMI, effort="low")
    back = await quick(client, 7)
    assert back["model"] == KIMI and back["chatQuick"]["effort"] == "xhigh"
    assert back["chatQuick"]["inputBudget"] == 7000
    assert reads == [(URL, KEY), (URL, KEY), (URL, OTHER)]
    path = tmp_path / "model.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    restored = FileModelSettingsStore(path, FAKE).load_profiles()
    assert restored.tasks == {"diagram": "default", "summary": "other"}
    assert restored.chat.settings.api_key == KEY and restored.for_task("summary").settings.api_key == OTHER
    assert restored.for_task("diagram").settings.model == restored.for_task("summary").settings.model == "model-b"
    assert restored.for_task("intent").settings.model == KIMI and restored.for_task("intent").input_budget == 6000
    assert restored.answer(16000).input_budget == 7000 and restored.answer(16000).choice.effort == "xhigh"
    await catalog(client, 8)
    previous = await quick(client, 8, model=FLASH)
    assert previous["chatQuick"]["effort"] == "none" and previous["chatQuick"]["inputBudget"] == 2000
    reset = await quick(client, 9, effort=None, inputBudget=None)
    assert reset["chatQuick"] == {"profileId": "default", "defaultBudget": 3496, "outputLimit": 600}
    assert (await quick(client, 10, effort=None, inputBudget=None))["version"] == 10


async def test_quick_rekey_and_template_edits_do_not_reuse_stale_choices(client, reads, tmp_path):
    await put(client, "default")
    await catalog(client, 1)
    await quick(client, 1, model=KIMI, effort="high", inputBudget=4096)
    edited = (await put(client, "default", version=2, apiKey=None, inputBudget=2560)).json()
    assert edited["profiles"][0]["chatModel"] == KIMI
    assert edited["chatQuick"]["inputBudget"] is None and edited["chatQuick"]["effort"] == "high"
    assert (await put(client, "default", version=3, apiKey=None, outputLimit=8180)).status_code == 422
    assert (await put(client, "default", version=3, apiKey=None, outputLimit=4097)).status_code == 422
    await catalog(client, 3)
    changed = (await put(client, "default", version=3, apiKey=OTHER)).json()
    assert "chatModel" not in changed["profiles"][0] and changed["chatQuick"]["effort"] is None
    await quick(client, 4, status=409, model=KIMI)
    assert reads == [(URL, KEY), (URL, KEY)]
    raw = json.loads((tmp_path / "model.json").read_text())
    assert "chat_choices" not in raw["profiles"][0] and raw["profiles"][0]["api_key"] == OTHER


async def test_quick_legacy_save_and_restart_do_not_require_discovery(client, reads, monkeypatch, tmp_path):
    await put(client, "default")
    await catalog(client, 1)
    await quick(client, 1, model=KIMI, effort="high", inputBudget=5120)
    original = {"provider": "openai", "model": KIMI, "baseUrl": URL, "expectedVersion": 2}
    legacy = await client.put(MODEL, json=original)
    assert legacy.json()["chatQuick"]["inputBudget"] == 5120
    path = tmp_path / "model.json"
    store = FileModelSettingsStore(path, FAKE)
    app.dependency_overrides[deps.get_settings_store] = lambda: store
    monkeypatch.setattr(chat_quick, "_last", None)
    restored = (await client.get(MODEL + "?includeVersion=true")).json()
    assert restored == legacy.json()
    assert (await state(client))["profiles"][0]["model"] == "model-b"
    await quick(client, 3, status=409, effort="xhigh")
    await quick(client, 3, status=422, inputBudget=8192)
    await quick(client, 3, inputBudget=4096)
    assert reads == [(URL, KEY)]
    store.locked = True
    before = path.read_bytes()
    assert (await quick(client, 0, status=409, effort=None))["detail"]["code"] == "profiles_locked"
    assert path.read_bytes() == before


@pytest.mark.parametrize(("model", "effort", "expected"), [
    (FLASH, "none", {"thinking": {"type": "disabled"}}),
    (FLASH, "max", {"thinking": {"type": "enabled"}, "reasoning_effort": "max"}),
    (KIMI, "xhigh", {"reasoning_effort": "xhigh"}),
])
async def test_quick_preview_and_wire_ledger_only_apply_to_chat(client, reads, model, effort, expected):
    del app.dependency_overrides[deps.get_llm_client]
    async with Provider() as provider:
        await put(client, "default", baseUrl=provider.url)
        await catalog(client, 1, provider.url)
        await quick(client, 1, model=model, effort=effort, inputBudget=2048)
        assert not provider.calls
        node = (await new_region(client))["rootNodeId"]
        base = f"/api/v1/nodes/{node}"
        estimate = await client.post(base + "/context/estimate", json={"question": "本次测试"})
        assert estimate.json()["limit"] == 2048
        stale = await client.post(base + "/messages", json={"content": "旧窗口", "modelVersion": 1})
        assert stale.status_code == 409 and not provider.calls
        answer = await ask(client, node, "本次测试")
        assert answer["context"]["limit"] == 2048 and len(provider.calls) == 1
        _, auth, body = provider.calls[0]
        assert auth == "Bearer " + KEY and body["model"] == model and body["max_tokens"] == 600
        assert {k: body[k] for k in ("thinking", "reasoning_effort") if k in body} == expected
        profiles = app.dependency_overrides[deps.get_settings_store]().load_profiles()
        auxiliary = await deps.get_diagram_client(profiles, await deps.get_llm_client(profiles))
        assert auxiliary.profile.input_budget == 3400
        assert [x async for x in auxiliary.chat_stream([{"role": "user", "content": "辅助测试"}])]
        aux = provider.calls[-1][2]
        assert aux["model"] == model and "thinking" not in aux and "reasoning_effort" not in aux
        assert reads == [(provider.url, KEY)]
