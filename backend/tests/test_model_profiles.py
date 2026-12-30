"""P03 连接的迁移、来源隔离、权限、乐观版本和任务绑定。只用合成数据。"""

import json
import stat

import pytest

from app.config import Settings
from app import deps
from app.deps import get_settings_store
from app.main import app
from domain.model_settings import ModelSettings
from infra.settings_store import FileModelSettingsStore

ROOT = "/api/v1/settings"
PROFILES = f"{ROOT}/model-profiles"
KEY = "private-fixture-not-real"
FAKE = ModelSettings("fake", "initial", "https://initial.example/v1")
FULL = ["chat", "stream", "structured"]


@pytest.mark.parametrize("provider", ["fake", "FAKE", "fake ", "", "unknown"])
def test_misconfigured_provider_is_not_an_online_opt_in(tmp_path, monkeypatch, provider):
    monkeypatch.setattr(deps, "settings", Settings(
        _env_file=None, model_settings_path=tmp_path / "synthetic.json", llm_provider=provider,
        openai_base_url="https://second.example/v1", openai_api_key=KEY, deepseek_api_key=None,
    ))
    profile = get_settings_store().load_profiles().chat
    assert profile.settings.provider == "fake" and profile.settings.api_key is None


def test_compatible_key_only_goes_to_an_explicitly_configured_origin():
    base = {"_env_file": None, "openai_api_key": KEY, "deepseek_api_key": None}
    assert Settings(**base).environment_keys() == {"https://api.openai.com": KEY}
    owner = "https://api.deepseek.com"
    assert Settings(**base, openai_base_url=owner + "/v1").environment_keys() == {owner: KEY}
    explicit = Settings(**(base | {"deepseek_api_key": "fixture-owner"}), openai_base_url=owner)
    assert explicit.environment_keys() == {owner: "fixture-owner"}


@pytest.mark.parametrize("provider", ["minimax", "compat", "openai", "OpenAI"])
def test_legacy_compatible_providers_keep_explicit_endpoints_without_guessing(tmp_path, monkeypatch, provider):
    old = Settings(
        _env_file=None, model_settings_path=tmp_path / "synthetic.json", llm_provider=provider,
        openai_base_url="https://second.example/v1", openai_api_key=KEY, deepseek_api_key=None,
    )
    monkeypatch.setattr(deps, "settings", old)
    selected = get_settings_store().load_profiles()
    assert selected.locked
    assert selected.chat.settings == ModelSettings("openai", old.default_llm_model, "https://second.example/v1", KEY)
    absent = Settings(_env_file=None, llm_provider=provider, deepseek_api_key=KEY)
    assert absent.default_provider == ("openai" if provider.lower() == "openai" else "fake")


def sample(version=0, **fields):
    return {
        "name": "备用", "provider": "openai", "model": "model-b", "baseUrl": "https://second.example/v1",
        "inputBudget": 3400, "outputLimit": 600, "apiKey": KEY, "capabilities": FULL,
        "expectedVersion": version, **fields,
    }


async def state(client):
    response = await client.get(PROFILES)
    assert response.status_code == 200
    assert KEY not in response.text and "apiKey" not in response.text
    return response.json()


async def put(client, profile_id, **kwargs):
    response = await client.put(f"{PROFILES}/{profile_id}", json=sample(**kwargs))
    assert KEY not in response.text and "apiKey" not in response.text
    return response


async def route(client, version, default="default", **tasks):
    return await client.put(f"{ROOT}/model-tasks", json={"expectedVersion": version, "defaultId": default, "tasks": tasks})


def test_old_templates_inherit_json_without_claiming_an_untested_transport(tmp_path):
    path = tmp_path / "model.json"
    common = dict(provider="openai", model="model", api_key=KEY, base_url="http://127.0.0.1:7864/v1")
    original = json.dumps(dict(schema=2, version=9, default_id="old", tasks={"intent": "old"}, profiles=[
        dict(**common, id="old", name="原对话", capabilities=["chat"], verified=["chat"]),
        dict(**common, id="probe", name="旧测试", capabilities=FULL, verified=FULL),
        dict(**common, id="vector", name="向量", capabilities=["embedding"], verified=["embedding"]),
    ]))
    path.write_text(original)
    store = FileModelSettingsStore(path, FAKE)
    profiles = store.load_profiles()
    assert path.read_text() == original and profiles.version == 9
    assert profiles.for_task("intent").capabilities == ("chat", "structured")
    assert profiles.chat.verified == ("chat",) and profiles.find("probe").verified == ("chat", "stream")
    assert profiles.find("vector").capabilities == profiles.find("vector").verified == ("embedding",)
    store.save_profiles(profiles)
    again = store.load_profiles()
    assert again.version == 10 and again.tasks == profiles.tasks and again.profiles == profiles.profiles
    assert again.chat.settings.api_key == KEY


def test_legacy_settings_are_read_without_modification_then_upgraded_on_first_write(tmp_path):
    path = tmp_path / "model.json"
    original = json.dumps({"provider": "openai", "base_url": "https://first.example/v1", "model": "a", "api_key": KEY})
    path.write_text(original)
    store = FileModelSettingsStore(path, FAKE)
    profiles = store.load_profiles()
    assert profiles.version == 0 and profiles.default_id == "default" and not profiles.tasks
    assert profiles.for_task("chat").settings.api_key == KEY and profiles.for_task("embedding") is None
    assert path.read_text() == original and KEY not in repr(profiles)
    store.save(store.load())
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    again = FileModelSettingsStore(path, FAKE)
    assert again.load_profiles().version == 1 and again.load().api_key == KEY
    assert again.load_profiles().for_task("summary").id == "default"


async def test_copy_change_address_and_delete_never_mix_keys(client, tmp_path):
    before = await state(client)
    assert [p["id"] for p in before["profiles"]] == ["default"]
    made = await put(client, "second")
    assert made.status_code == 200
    real = made.json()["profiles"][1]
    assert real["verified"] == [] and real["ready"]
    assert (await client.get(f"{ROOT}/model")).json()["provider"] == "fake"
    # 复制模板不能同时复制密钥。自己的原地址可以沿用，但换协议、主机、端口都不行。
    denied = await put(client, "third", version=1, name="复制", apiKey=None)
    assert denied.status_code == 422 and "密钥" in denied.text
    for url in ("https://new.example", "https://second.example:9443", "https://second.example.other"):
        denied = await put(client, "second", version=1, apiKey=None, baseUrl=url)
        assert denied.status_code == 422 and "密钥" in denied.text
    assert (await state(client)) == made.json()
    result = await put(client, "second", version=1, apiKey=None, model="new-model")
    assert result.status_code == 200 and result.json()["version"] == 2
    selected = await route(client, 2, "second")
    assert selected.status_code == 200
    assert (await client.get(f"{ROOT}/model")).json()["model"] == "new-model"
    assert (await client.delete(f"{PROFILES}/second?expectedVersion=3")).status_code == 409
    assert (await route(client, 3, summary="second")).status_code == 200
    assert (await client.delete(f"{PROFILES}/second?expectedVersion=4")).status_code == 409
    assert (await route(client, 4)).status_code == 200
    assert (await client.delete(f"{PROFILES}/second?expectedVersion=5")).status_code == 200
    assert KEY not in (tmp_path / "model.json").read_text()


async def test_old_request_cannot_overwrite_another_settings_window(client):
    assert (await put(client, "second")).status_code == 200
    stale = await put(client, "another", name="另一套")
    assert stale.status_code == 409 and stale.json()["detail"]["code"] == "profiles_changed"
    assert (await route(client, 0, summary="second")).status_code == 409
    assert (await client.delete(f"{PROFILES}/second?expectedVersion=0")).status_code == 409
    assert (await client.delete(f"{PROFILES}/unknown?expectedVersion=1")).status_code == 404
    assert len((await state(client))["profiles"]) == 2


async def test_legacy_dialog_uses_the_same_snapshot_and_stale_test_cannot_send(client):
    legacy = f"{ROOT}/model"
    assert "version" not in (await client.get(legacy)).json()
    assert (await client.get(legacy + "?includeVersion=true")).json()["version"] == 0
    assert (await put(client, "second")).status_code == 200
    assert (await route(client, 1, chat="second")).status_code == 200
    stale = {"provider": "openai", "model": "new", "baseUrl": "http://127.0.0.1:9", "expectedVersion": 0}
    for result in (await client.put(legacy, json=stale), await client.post(legacy + "/test", json=stale)):
        assert result.status_code == 409 and result.json()["detail"]["code"] == "profiles_changed"
    assert (await client.get(legacy + "?includeVersion=true")).json()["version"] == 2
    changed = await client.put(legacy, json={"provider": "fake", "expectedVersion": 2})
    assert changed.json()["version"] == 3
    assert (await state(client))["tasks"] == {}


async def test_locked_environment_can_neither_reveal_nor_overwrite_stored_profiles(client, tmp_path):
    assert (await put(client, "second")).status_code == 200
    path = tmp_path / "model.json"
    saved = path.read_bytes()
    app.dependency_overrides[get_settings_store] = lambda: FileModelSettingsStore(path, FAKE, locked=True)
    locked = await state(client)
    assert locked["locked"] and [p["model"] for p in locked["profiles"]] == ["initial"]
    assert (await put(client, "third")).status_code == 409
    assert (await route(client, 0)).status_code == 409
    assert (await client.delete(f"{PROFILES}/default?expectedVersion=0")).status_code == 409
    check = await client.post(f"{PROFILES}/default/test", json={"capability": "chat", "expectedVersion": 0})
    assert check.status_code == 409
    assert path.read_bytes() == saved


async def test_environment_key_is_never_copied_into_profiles(client, tmp_path):
    store = FileModelSettingsStore(tmp_path / "model.json", FAKE, environment_keys={"https://second.example": KEY})
    app.dependency_overrides[get_settings_store] = lambda: store
    assert (await put(client, "second", apiKey=None)).status_code == 200
    assert (await route(client, 1, chat="second")).status_code == 200
    assert store.load().api_key == KEY and KEY not in store.path.read_text()
    store.environment_keys.clear()
    assert store.load().api_key is None
    assert not (await state(client))["profiles"][1]["ready"]


async def test_legacy_test_route_never_borrows_credentials_when_locked(client, tmp_path):
    locked = ModelSettings("openai", "locked", "https://second.example/v1", KEY)
    app.dependency_overrides[get_settings_store] = lambda: FileModelSettingsStore(tmp_path / "model.json", locked, locked=True)
    result = await client.post(f"{ROOT}/model/test", json={
        "provider": "openai", "model": "other", "baseUrl": "https://second.example/other",
    })
    assert result.status_code == 409 and result.json()["detail"]["code"] == "profiles_locked"
    assert KEY not in result.text


@pytest.mark.parametrize("change", [
    {"name": " "}, {"provider": "unknown"}, {"capabilities": []}, {"capabilities": ["chat", "chat"]},
    {"capabilities": ["chat", "bogus"]}, {"capabilities": ["stream"]}, {"inputBudget": -1},
    {"outputLimit": 0}, {"model": ""}, {"baseUrl": "https://example.org?api_key=" + KEY},
    {"baseUrl": "https://name:" + KEY + "@example.org/v1"}, {"baseUrl": "https://example.org:bad/v1"},
    {"baseUrl": "https://example.org/#" + KEY}, {"apiKey": KEY * 50}, {"unexpected": KEY},
])
async def test_bad_profiles_never_echo_secret_fields(client, change):
    result = await client.put(f"{PROFILES}/second", json=sample(**change))
    assert result.status_code == 422 and KEY not in result.text
    assert (await state(client))["version"] == 0


async def test_no_remote_embeddings_no_unannounced_task_substitutions(client):
    remote = await put(client, "remote", capabilities=["embedding"])
    assert remote.status_code == 422 and "本机" in remote.text
    local = await put(client, "embed", capabilities=["embedding"], baseUrl="http://127.0.0.1:11434/v1", apiKey=None)
    assert local.status_code == 200
    assert (await route(client, 1, default="embed")).status_code == 422
    assert (await route(client, 1, chat="embed")).status_code == 422
    assert (await route(client, 1, diagram="embed")).status_code == 422
    assert (await route(client, 1, embedding="missing")).status_code == 404
    assert (await route(client, 1, embedding="default")).status_code == 422
    assert (await route(client, 1, embedding="embed")).status_code == 200
    assert (await put(client, "embed", version=2, capabilities=FULL)).status_code == 422
    assert (await state(client))["tasks"] == {"embedding": "embed"}


async def test_legacy_offline_switch_disconnects_external_tasks_without_deleting_them(client):
    assert (await put(client, "second")).status_code == 200
    assert (await route(client, 1, summary="second", diagram="second")).status_code == 200
    changed = await client.put(f"{ROOT}/model", json={"provider": "fake"})
    assert changed.status_code == 200 and changed.json()["provider"] == "fake"
    now = await state(client)
    assert len(now["profiles"]) == 2 and now["tasks"] == {}
    assert now["profiles"][1]["ready"]


async def test_profile_writes_are_atomic_on_failure(client, tmp_path, monkeypatch):
    assert (await put(client, "second")).status_code == 200
    path = tmp_path / "model.json"
    saved = path.read_bytes()

    def refuse(*_):
        raise OSError("cannot write " + KEY)

    monkeypatch.setattr("infra.settings_store.os.replace", refuse)
    result = await put(client, "second", version=1, model="new-model")
    assert result.status_code == 500 and KEY not in result.text
    assert saved == path.read_bytes() and not list(tmp_path.glob("*.tmp"))


def test_retired_binding_cannot_disable_other_profiles_or_rewrite_the_store(tmp_path):
    store = FileModelSettingsStore(tmp_path / "model.json", FAKE)
    saved = store.save_profiles(store.load_profiles())
    raw = json.loads(store.path.read_text())
    raw["tasks"] = {"knowledge": "default", "followUps": "default"}
    store.path.write_text(json.dumps(raw))
    before = store.path.read_bytes()
    current = store.load_profiles()
    assert current.profiles == saved.profiles and current.version == saved.version
    assert current.tasks == {"followUps": "default"} and store.path.read_bytes() == before
    raw["tasks"]["unknown"] = "default"
    store.path.write_text(json.dumps(raw))
    assert store.load_profiles().problem


async def test_real_model_shell_ignores_legacy_demo_and_checks_active_chat_only(client, monkeypatch):
    """旧演示资料可读，其他模板的密钥不能让当前对话跳过配置。"""
    monkeypatch.setattr(deps.settings, "mindnova_real_model_only", True)
    url = f"{ROOT}/model?includeVersion=true"

    async def ready():
        response = await client.get(url)
        assert response.status_code == 200 and KEY not in response.text
        return response.json()["chatReady"]

    assert not await ready()
    assert (await client.put(f"{ROOT}/model", json={"provider": "fake"})).status_code == 422
    assert (await put(client, "demo", provider="fake", model="", baseUrl="", apiKey=None)).status_code == 422
    assert (await put(client, "second")).status_code == 200
    assert not await ready()
    # 旧设置还在；不能通过选为默认模型或给其他任务指定旧模板重新启用。
    assert (await route(client, 1, chat="second")).status_code == 422
    assert (await route(client, 1, default="second", summary="default")).status_code == 422
    assert (await route(client, 1, default="second")).status_code == 200
    assert await ready()
    assert (await route(client, 2, default="second", chat="default")).status_code == 422


async def test_real_model_shell_needs_key_for_remote_but_not_loopback(client, tmp_path, monkeypatch):
    monkeypatch.setattr(deps.settings, "mindnova_real_model_only", True)
    remote = ModelSettings("openai", "missing-key", "https://second.example/v1")
    store = FileModelSettingsStore(tmp_path / "absent.json", remote)
    app.dependency_overrides[get_settings_store] = lambda: store
    url = f"{ROOT}/model"
    assert not (await client.get(url + "?includeVersion=true")).json()["chatReady"]
    data = {"provider": "openai", "expectedVersion": 0, "model": "local", "baseUrl": remote.base_url}
    assert (await client.put(url, json=data)).status_code == 422
    data["baseUrl"] = "http://127.0.0.1:11434/v1"
    result = await client.put(url, json=data)
    assert result.status_code == 200 and result.json()["chatReady"]
    assert (await client.get(url + "?includeVersion=true")).json()["chatReady"]
