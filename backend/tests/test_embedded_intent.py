"""隔离权重与模型传输，覆盖本机选择、隐私边界、升级、失败和删除。"""
import asyncio
import hashlib
import json
from uuid import uuid4

import pytest

from app.deps_study import get_embedded_intent
from app.main import app
from domain.local_intent import WEIGHTS, LocalFailure, Weight
from infra import intent_weights
from infra.intent_weights import IntentWeights, _trusted
from infra.metal_intent import MetalIntent
from services.embedded_intent import EmbeddedIntent
from services.local_prompt import LocalPrompt, grounded_capsule
from services.answer_context import Material
from services.errors import ConflictError
from tests.test_intent import ANSWER, Model, request, start, use_model

ROOT = "/api/v1/settings/local-intent"
SETTINGS = "/api/v1/settings/model?includeVersion=true"
MAIN, SMALL = "Q4_K_M", "Q4_K_S"
FIXTURE = b"tiny local weight for test"


@pytest.fixture
def store(tmp_path, monkeypatch):
    for key in (MAIN, SMALL):
        monkeypatch.setitem(WEIGHTS, key, Weight(key, len(FIXTURE), hashlib.sha256(FIXTURE).hexdigest()))
    return IntentWeights(tmp_path)


def stage(store, variant=MAIN, data=FIXTURE):
    file = store.root / (WEIGHTS[variant].name + ".part")
    file.write_bytes(data)
    return file


class Core:
    def __init__(self):
        self.calls = []
        self.failure = None
        self.unloads = 0

    def stage(self):
        return "idle"

    async def unload(self):
        self.unloads += 1

    async def predict(self, variant, make, guard, **policy):
        guard()
        data = make(1)
        self.calls.append((variant, data["mode"], json.loads(data["user"])))
        if self.failure:
            raise LocalFailure(self.failure)
        if data["mode"] == "branches":
            return {"branches": [{"title": "观察", "question": "怎样比较？"}]}, data
        return {"completion": "请举一个例子。"}, data


async def activate(store):
    local = EmbeddedIntent(store, Core())
    stage(store)
    await local.manage("install", MAIN, None)
    await local.download
    assert local.status().selected == MAIN and local.status().choices[0].installed
    return local


async def test_private_only_request_body_and_install_never_changes_chat(client, store):
    assert (await client.get(ROOT)).status_code == 404
    local = EmbeddedIntent(store, Core())
    app.dependency_overrides[get_embedded_intent] = lambda: local
    before = (await client.get(SETTINGS)).json()
    initial = before.pop("localIntent")
    assert initial["stage"] == "idle" and "selected" not in initial
    bad = await client.post(ROOT, json=dict(command="install", variant=MAIN, url="https://untrusted.example"))
    assert bad.status_code == 422 and "untrusted" not in bad.text
    stage(store)
    started = await client.post(ROOT, json=dict(command="install", variant=MAIN))
    assert started.json()["target"] == MAIN
    await local.download
    state = (await client.get(ROOT)).json()
    assert state["choices"][0]["installed"] and state["revision"] and "path" not in state
    after = (await client.get(SETTINGS)).json()
    assert after.pop("localIntent") == state and after == before
    assert (await client.post(ROOT, json={"command": "configured"})).status_code == 409
    assert (await client.post(ROOT, json={"command": "unload", "revision": state["revision"]})).status_code == 200
    assert local.runtime.unloads == 2


@pytest.mark.parametrize("mode", ["branch", "branches"])
async def test_local_no_directions_is_valid_with_or_without_first_question(client, store, mode):
    node, body = await start(client)
    network = Model({"completion": "network"})
    use_model(network)
    local = await activate(store)
    app.dependency_overrides[get_embedded_intent] = lambda: local

    async def predict(variant, make, guard, **policy):
        guard()
        sent = make(1)
        assert "没有值得深入的方向就填 null" in sent["system"]
        result = {"state": "继续", "branches": None, "background": None}
        if mode == "branch":
            result["completion"] = "如何验证这个判断？"
        return result, sent

    local.runtime.predict = predict
    response = await request(client, node, body, mode=mode, withDirections=mode == "branch",
                             localRevision=local.choice.revision, selection=ANSWER[:6])
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["branches"] == [] and not data.get("missing")
    if mode == "branch":
        assert data["completion"] == "如何验证这个判断？"
    assert not network.calls


async def test_inference_receipt_scope_source_and_never_online_fallback(client, store):
    node, body = await start(client)
    network = Model({"completion": "network"})
    use_model(network)
    local = await activate(store)
    app.dependency_overrides[get_embedded_intent] = lambda: local

    async def ask(**kwargs):
        return await request(client, node, body, **{"requestId": str(uuid4()), **kwargs})

    rev = local.choice.revision
    assert (await ask()).status_code == 409
    selection = ANSWER[:6]
    payload = dict(localRevision=rev, selection=selection, mode="branch", requestId=str(uuid4()))
    for _ in range(2):
        resp = await ask(**payload)
        assert resp.status_code == 200 and resp.json()["completion"] == "请举一个例子。"
    assert len(local.runtime.calls) == 1 and local.runtime.calls[0][2]["Selection"] == selection
    assert (await ask(localRevision=rev, mode="branches")).json()["branches"][0]["title"] == "观察"
    assert (await ask(localRevision=rev, selection="不属于原文", mode="branch")).status_code == 422
    local.runtime.failure = "可用内存不足"
    assert (await ask(localRevision=rev)).status_code == 409
    await local.manage("remove", MAIN, rev)
    assert not local.status().choices[0].installed and local.choice.selected == MAIN
    assert (await ask(localRevision=rev)).status_code == 409
    assert (await ask(localRevision=local.choice.revision)).status_code == 409
    restart = EmbeddedIntent(IntentWeights(store.root), Core())
    assert restart.choice == local.choice
    old_rev = local.choice.revision
    await local.manage("configured", None, old_rev)
    assert (await ask(localRevision=old_rev)).status_code == 409
    assert not network.calls
    assert (await ask(localRevision=local.choice.revision)).json()["completion"] == "network"
    assert len(network.calls) == 1
    app.dependency_overrides.pop(get_embedded_intent)
    assert (await ask(localRevision=old_rev)).status_code == 409 and len(network.calls) == 1


async def test_task_routing_keeps_weights_and_version_guard_when_switching_intent(client, store, monkeypatch):
    from tests.test_model_profiles import ROOT as API, put, state

    node, body = await start(client)
    local = await activate(store)
    app.dependency_overrides[get_embedded_intent] = lambda: local
    rev = local.choice.revision
    network = Model({"completion": "远程补全"})
    monkeypatch.setattr("app.deps.client_for", lambda _: network)
    assert (await put(client, "light", inputBudget=16000)).status_code == 200

    async def assign(version, tasks, **extra):
        return await client.put(API + "/model-tasks", json={
            "defaultId": "default", "expectedVersion": version, "tasks": tasks, **extra})

    async def ask(version, **extra):
        return await request(client, node, body, modelVersion=version, requestId=str(uuid4()), **extra)

    # 旧配置有备用模板但本机已启用。新版本读取时仍在本机执行。
    routes = {"intent": "light", "summary": "light"}
    assert (await assign(1, routes)).status_code == 200
    assert "intentSource" not in await state(client)
    assert (await ask(2, localRevision=rev)).json()["completion"] == "请举一个例子。"
    assert (await ask(2)).status_code == 409 and not network.calls

    result = await assign(2, routes, intentSource="api")
    assert result.status_code == 200 and result.json()["intentSource"] == "api"
    after = (await client.get(SETTINGS)).json()
    assert after["intentSource"] == "api" and after["localIntent"]["revision"] == rev
    assert after["provider"] == "fake" and after["taskModels"]["intent"]["model"] == "model-b"
    assert (await ask(2)).status_code == 409
    assert (await ask(3, localRevision=rev)).status_code == 409
    assert not network.calls
    assert (await ask(3)).json()["completion"] == "远程补全"
    assert len(network.calls) == 1 and len(local.runtime.calls) == 1 and local.runtime.unloads == 1
    assert (await assign(2, {}, intentSource="local")).status_code == 409
    assert (await assign(3, {}, intentSource="unknown")).status_code == 422
    assert await state(client) == result.json()

    # 旧客户端只修改其他任务不能清掉显式来源。
    saved = await assign(3, {"intent": "light"})
    assert saved.json()["intentSource"] == "api"
    saved = await assign(4, {"summary": "light"}, intentSource="local")
    assert saved.json()["intentSource"] == "local"
    assert (await ask(5, localRevision=rev)).json()["completion"] == "请举一个例子。"
    assert (await ask(5)).status_code == 409
    await local.manage("configured", None, rev)
    assert (await ask(5, localRevision=local.choice.revision)).status_code == 409
    app.dependency_overrides[get_embedded_intent] = lambda: None
    assert (await ask(5)).status_code == 409
    assert len(network.calls) == 1 and len(local.runtime.calls) == 2


async def test_replacement_only_after_checksum_and_detects_changed_file(store):
    local = await activate(store)
    old = local.choice
    broken = stage(store, SMALL, b"x" * len(FIXTURE))
    await local.manage("install", SMALL, old.revision)
    await local.download
    assert "校验" in local.status().problem and not broken.exists() and old == local.choice
    with store.checked(MAIN) as f:
        assert f.read() == FIXTURE
    stage(store, SMALL)
    await local.manage("install", SMALL, old.revision)
    await local.download
    assert local.choice.selected == SMALL
    assert store.read() == local.choice
    await local.manage("use", MAIN, local.choice.revision)
    await local.download
    assert local.choice.selected == MAIN
    (store.root / WEIGHTS[MAIN].name).write_bytes(b"x" * len(FIXTURE))
    with pytest.raises(LocalFailure):
        store.checked(MAIN)
    assert not store.state(MAIN).installed
    assert store.state(SMALL).installed


async def test_no_overlapping_downloads_pause_resume_and_delete(store, monkeypatch):
    started = asyncio.Event()
    offsets = []

    async def download(weight, file, offset):
        offsets.append(offset)
        if not offset:
            file.write(FIXTURE[:4])
            started.set()
            await asyncio.Event().wait()
        file.seek(offset)
        file.write(FIXTURE[offset:])

    monkeypatch.setattr(intent_weights, "_download", download)
    local = EmbeddedIntent(store, Core())
    state = await local.manage("install", MAIN, None)
    await started.wait()
    with pytest.raises(ConflictError):
        await local.manage("install", SMALL, state.revision)
    paused = await local.manage("pause", None, state.revision)
    assert not paused.target and paused.choices[0].partial == 4 and paused.selected == MAIN
    await local.manage("install", MAIN, paused.revision)
    await local.download
    assert offsets == [0, 4] and local.status().choices[0].installed
    stage(store, MAIN, b"x")
    await local.manage("remove", MAIN, local.choice.revision)
    assert not list(store.root.glob("*.gguf*"))


async def test_tamper_and_read_only_paths_do_not_follow_links(store):
    target = store.root / "other"
    target.write_bytes(FIXTURE)
    link = store.root / (WEIGHTS[MAIN].name + ".part")
    link.symlink_to(target)
    with pytest.raises(OSError):
        await store.install(MAIN, lambda: None)
    assert target.read_bytes() == FIXTURE
    store.settings.write_text("invalid")
    local = EmbeddedIntent(store, Core())
    assert local.choice.selected and local.status().problem
    with pytest.raises(ConflictError):
        local.check(None)
    assert local.status().invalid
    with pytest.raises(ConflictError):
        local.check(local.choice.revision)
    await local.manage("configured", None, local.choice.revision)
    assert local.check(local.choice.revision) is None and not local.status().invalid


async def test_removing_all_weights_does_not_use_online_task_on_restart(store, tmp_path):
    saved = tmp_path / "local-intent.json"
    folder = tmp_path / "models" / "intent"
    folder.mkdir(parents=True)
    active = await activate(IntentWeights(folder, saved))
    (folder / WEIGHTS[MAIN].name).unlink()
    folder.rmdir()
    reopened = EmbeddedIntent(IntentWeights(folder, saved), Core())
    assert reopened.check(active.choice.revision) == MAIN
    assert not reopened.status().choices[0].installed
    with pytest.raises(ConflictError):
        reopened.check(None)


def test_download_origin_only():
    assert _trusted(WEIGHTS[MAIN].url) and _trusted("https://us.aws.cdn.hf.co/file")
    for url in ("http://huggingface.co/file", "https://hf.co.invalid", "https://a@cdn.hf.co",
                "https://cdn.hf.co:444/file", "https://evil-huggingface.co/file", "file:///tmp/test"):
        assert not _trusted(url)


async def test_no_overlapping_workers_pressure_and_generation(store, tmp_path):
    local = await activate(store)
    with store.lease(), pytest.raises(LocalFailure):
        store.lease()
    core = MetalIntent(tmp_path / "absent", store)
    core.blocked_until = float("inf")
    with pytest.raises(LocalFailure, match="内存"):
        await core.predict(MAIN, lambda scale: {}, lambda: None)
    core.blocked_until = 0
    with pytest.raises(LocalFailure, match="组件缺失"):
        await core.predict(MAIN, lambda scale: {}, lambda: None)
    assert core.stage() == "idle"
    await local.close()
    with pytest.raises(ConflictError):
        local.check(local.choice.revision)


def test_grounding_needs_distinct_sources_visible_after_token_budget():
    material = Material("怎么判断曝光？", "快门影响曝光时间。", "x", "r", None,
                        (("什么是乘积？", "定值乘积可用反比例描述。"),))
    prompt = LocalPrompt("chat", material, None, True)
    idea = {"prior": "反比例", "current": "快门", "title": "反比例与曝光", "question": "快门和感光度何时符合反比例？"}
    data = {"completion": "如何减少抖动？", "capsule": idea}
    assert grounded_capsule(data, prompt.request())
    assert not grounded_capsule(data, prompt.request(0.5))
    assert not grounded_capsule({**data, "completion": None}, prompt.request())
    for patch in ({"prior": "根本不存在"}, {"current": "感光度"}, {"title": "速率", "question": "光圈呢？"}):
        assert not grounded_capsule({**data, "capsule": {**idea, **patch}}, prompt.request())
