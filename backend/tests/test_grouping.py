"""H04、H05。建议、收费命名、人工采纳各自有边界。"""
import json
import uuid

import pytest

from app.deps import get_model_profiles, get_relation_client
from tests.legacy_graph import legacy_graph_client as client
from tests.legacy_graph.deps import get_discovery_service
from app.main import app
from domain.matching import match_score
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from tests.http_helpers import ask, new_region
from tests.test_graph_views import change, path
from tests.test_relations_api import everything, root

TEXT = "梯度下降如何使用损失曲线选择步长，避免反复越过最低点？"


def groups(region):
    return f"/api/v1/regions/{region['id']}/groups"


async def prepare(client, n=2):
    r = await new_region(client, "优化算法")
    await ask(client, r["rootNodeId"], TEXT)
    keys = [r["rootNodeId"]]
    for i in range(1, n):
        keys.append(await root(client, r, f"调参实验 {i}", TEXT))
    return r, keys


async def preview(client, region, **options):
    response = await client.post(groups(region) + "/preview", json={"threshold": .35, **options})
    assert response.status_code == 200, response.text
    return response.json()


async def test_h05_manual_no_generation_has_no_permissions_or_text_copies(client):
    r, ids = await prepare(client)
    unanswered = await root(client, r, "尚未提问")
    before = await everything()
    draft = await preview(client, r)
    assert draft["missing"] == 2 and "未知" in draft["note"]
    assert draft["method"] == "terms" and draft["model"]["available"] is False
    assert set(draft["sources"]) == set(ids) and unanswered not in draft["sources"]
    assert len(draft["items"]) == 1
    idea = draft["items"][0]
    assert idea["final"] and not idea["name"] and sorted(ids) == idea["leaves"]
    assert idea["distance"] == pytest.approx(.2)
    assert await everything() == before
    target = groups(r) + "/apply"
    for title in ("", "知识", "相关内容", "综合2", "同" * 41):
        result = await client.post(target, json=change(draftId=draft["draftId"], names={idea["id"]: title}))
        assert result.status_code == 422
    assert (await client.post(target, json=change(draftId=draft["draftId"], names={"other": "调参"}))).status_code == 422
    request = change(draftId=draft["draftId"], names={idea["id"]: "步长与损失曲线"})
    result = await client.post(target, json=request)
    assert result.status_code == 200, result.text
    assert (await client.post(target, json=request)).json() == result.json()
    stored = result.json()["groups"][0]
    assert stored["name"] == "步长与损失曲线" and sorted(stored["members"]) == sorted(ids)
    assert stored["refs"] == {k: v["messageId"] for k, v in draft["sources"].items()}
    after = await everything()
    for table in ("messages", "nodes", "node_layouts", "links", "edges", "regions"):
        assert after[table] == before[table]
    assert TEXT not in str(after["graph_views"])
    steps = (await client.get(f"/api/v1/regions/{r['id']}/timeline")).json()
    assert steps[-1]["kind"] == "group" and not any(step["inferred"] for step in steps)
    edit = {"id": stored["id"], "name": "梯度的方向", "members": stored["members"]}
    renamed = await client.put(path(r), json=change(1, groups=[edit]))
    assert renamed.json()["groups"][0]["refs"] == stored["refs"]


async def test_group_proposals_cannot_reuse_stale_or_foreign_evidence(client):
    r, ids = await prepare(client)
    other = await new_region(client)
    bad = await client.post(groups(r) + "/preview", json={"nodeIds": [ids[0], other["rootNodeId"]], "threshold": .3})
    assert bad.status_code == 422
    no_model = await client.post(groups(r) + "/preview", json={"threshold": .3, "method": "semantic"})
    assert no_model.status_code == 422
    draft = await preview(client, r)
    request = change(draftId=draft["draftId"], names={draft["items"][0]["id"]: "调参方法"})
    assert (await client.post(groups(other) + "/apply", json=request)).status_code == 409
    await ask(client, ids[1], "现在需要研究另一条路径")
    assert (await client.post(groups(r) + "/apply", json=request)).status_code == 409


class Advice:
    def __init__(self, mode):
        self.mode = mode
        self.calls = 0

    async def chat_stream(self, messages, json_output):
        self.calls += 1
        assert json_output and "GROUP_JSON" in messages[0]["content"]
        material = json.loads(messages[1]["content"])
        assert len(material["sources"]) == 2
        assert all(item["text"] == TEXT for item in material["sources"])
        rows = [{"id": item["id"], "quote": "损失曲线", "reason": "都研究步长对损失曲线的影响"}
                for item in material["sources"]]
        if self.mode == "missing":
            rows.pop()
        if self.mode == "invented":
            rows[0]["quote"] = "原话没有这个例子"
        name = "知识" if self.mode == "generic" else "损失曲线与优化步长"
        yield json.dumps({"groups": [{"id": "g1", "name": name, "members": rows}]})


@pytest.mark.parametrize("mode", ["missing", "invented", "generic", "valid"])
async def test_h05_model_checked_per_member_and_only_once(client, monkeypatch, mode):
    r, ids = await prepare(client)
    model = Advice(mode)
    settings = ModelProfiles.single(ModelSettings("openai", "example", "http://127.0.0.1:1111"))
    monkeypatch.setitem(app.dependency_overrides, get_model_profiles, lambda: settings)
    monkeypatch.setitem(app.dependency_overrides, get_relation_client, lambda: model)
    draft = await preview(client, r)
    assert draft["model"]["available"] and model.calls == 0
    group_id = draft["items"][0]["id"]
    request = dict(requestId=str(uuid.uuid4()), modelProfileId="default", expectedVersion=0, maxCalls=1,
                   draftId=draft["draftId"], proposalIds=[group_id])
    url = groups(r) + "/name"
    assert (await client.post(url, json=dict(request, maxCalls=True))).status_code == 422
    bad = dict(request, requestId=str(uuid.uuid4()), expectedVersion=3)
    assert (await client.post(url, json=bad)).status_code == 409
    assert model.calls == 0
    first = await client.post(url, json=request)
    assert first.status_code == 200, first.text
    assert (await client.post(url, json=request)).json() == first.json()
    assert model.calls == 1 and (await client.get(path(r))).json()["groups"] == []
    result = first.json()["items"][0]
    if mode != "valid":
        assert not result["name"] and not result["reasons"] and result["warning"]
    else:
        assert result["name"] and set(result["reasons"]) == set(ids) and not result["warning"]
    body = change(draftId=first.json()["draftId"], names={group_id: result["name"] or "手动命名"})
    stored = (await client.post(groups(r) + "/apply", json=body)).json()["groups"][0]
    assert stored["reasons"] == result["reasons"] and model.calls == 1


class Vectors:
    embedding = object()

    def __init__(self, missing=False):
        self.missing = missing

    async def analyze(self, region, ids):
        keys = sorted(ids)
        values = [.12, .31, .33]
        pairs = [(a, b) for index, a in enumerate(keys) for b in keys[index + 1:]]
        return {pair: match_score(1 - d, 1 - d, 1 - d, None, None) for pair, d in zip(pairs, values)
                if not self.missing or d != .31}


async def test_h04_semantic_cut_unknown_links_and_nested_tree(client, monkeypatch):
    r, ids = await prepare(client, 3)
    vectors = Vectors()
    monkeypatch.setitem(app.dependency_overrides, get_discovery_service, lambda: vectors)
    fine = await preview(client, r, method="semantic", threshold=.30)
    assert len(fine["items"]) == 1 and len(fine["items"][0]["leaves"]) == 2
    vectors.missing = True
    unknown = await preview(client, r, method="semantic")
    assert len(unknown["items"]) == 1 and unknown["missing"] == 1
    vectors.missing = False
    limited = await preview(client, r, method="semantic", depth=1)
    assert len(limited["items"]) == 1
    full = await preview(client, r, method="semantic")
    a, b = full["items"]
    assert b["distance"] == pytest.approx(.32)
    assert not a["final"] and b["final"] and b["depth"] == 2
    payload = change(draftId=full["draftId"], names={a["id"]: "内层分组", b["id"]: "上层分组"})
    saved = await client.post(groups(r) + "/apply", json=payload)
    assert saved.status_code == 200, saved.text
    parent = saved.json()["groups"][1]
    assert a["id"] in parent["members"] and len(parent["members"]) == 2
    assert sorted(parent["refs"]) == sorted(ids)
    assert (await client.post(groups(r) + "/preview", json={"threshold": .35})).status_code == 422


async def test_whole_tree_counts_as_one_unit_and_vectors_are_opt_in(client, monkeypatch):
    from tests.test_semantic_api import remove, save
    from tests.test_relations_api import training
    r, a, b, c = await training(client)
    relation = await save(client, r, a, b)
    monkeypatch.setitem(app.dependency_overrides, get_discovery_service, lambda: Vectors())
    tree = path(r)
    plain = (await client.post(tree + "/preview", json={})).json()
    assert plain["primaryEdges"][0]["similarity"] is None
    picked = (await client.post(tree + "/preview", json={"useVectors": True})).json()
    assert picked["primaryEdges"][0]["similarity"] == pytest.approx(.88)
    assert (await client.post(tree + "/apply", json=change(draftId=picked["draftId"]))).is_success
    assert (await client.post(groups(r) + "/preview", json={"nodeIds": [b, c], "threshold": 1})).status_code == 422
    proposal = await preview(client, r, method="semantic", nodeIds=[a, c])
    item = proposal["items"][0]
    assert sorted(item["members"]) == sorted([a, c]) and sorted(item["leaves"]) == sorted([a, b, c])
    payload = change(1, draftId=proposal["draftId"], names={item["id"]: "优化方法"})
    group = (await client.post(groups(r) + "/apply", json=payload)).json()["groups"][0]
    assert set(group["refs"]) == {a, b, c}
    await remove(client, r, relation)
    view = (await client.get(tree)).json()
    assert b in view["roots"] and set(view["groups"][0]["refs"]) == {a, c}
    assert not any(s["inferred"] for s in (await client.get(f"/api/v1/regions/{r['id']}/timeline")).json())


async def test_naming_over_context_limit_does_not_call_model(client, monkeypatch):
    from dataclasses import replace

    r, _ = await prepare(client)
    model = Advice("valid")
    settings = ModelProfiles.single(ModelSettings("openai", "example", "http://127.0.0.1:1111"))
    limited = settings.with_profile(replace(settings.chat, input_budget=128))
    monkeypatch.setitem(app.dependency_overrides, get_model_profiles, lambda: limited)
    monkeypatch.setitem(app.dependency_overrides, get_relation_client, lambda: model)
    draft = await preview(client, r)
    body = dict(requestId=str(uuid.uuid4()), modelProfileId="default", expectedVersion=0, maxCalls=1,
                draftId=draft["draftId"], proposalIds=[draft["items"][0]["id"]])
    response = await client.post(groups(r) + "/name", json=body)
    assert response.status_code == 422 and "预算" in response.text
    assert model.calls == 0


def test_nested_reassignment_invalidates_outer_explanations_but_not_other_groups():
    from domain.graph_view import Parent, TopicGroup, supported_groups

    inside = TopicGroup("i", "内层", ["a", "c"])
    outer = TopicGroup("o", "外层", ["i", "e"], {"a": "x", "b": "y", "c": "z", "e": "q"}, {"a": "旧依据"})
    fixed = TopicGroup("f", "另一组", ["p", "q"], {"p": "p1", "q": "q1"}, {"q": "保留"})
    original = [inside, outer, fixed]
    assert supported_groups(original, [Parent("r", "a", "b", .9, True)]) == original
    result = supported_groups(original, [Parent("t", "a", "d", .9, True)])
    assert set(result[1].refs) == {"a", "c", "e"} and result[1].reasons == {}
    assert result[2] == fixed

async def test_group_shows_shared_question_even_when_another_one_is_longer(client):
    r, ids = await prepare(client)
    await ask(client, ids[0], "请解释柠檬茶的香味来源以及不同产地果实之间的差异，详细说明冲泡过程。" * 2)
    draft = await preview(client, r, threshold=1)
    assert draft["sources"][ids[0]]["text"] == TEXT
    assert not {"如何", "使用"} & set(draft["items"][0]["terms"])
