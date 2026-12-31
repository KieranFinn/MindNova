"""预览、付费命名和采纳三个时点的成员范围都应独立核对。"""
import json
import uuid

import pytest

from app.deps import get_model_profiles, get_relation_client
from app.main import app
from domain.group_suggestions import Passage, Suggestion, selections, subset
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from services.grouping import GroupDraft, _read
from tests.legacy_graph import legacy_graph_client as client
from tests.test_graph_views import change, path
from tests.test_grouping import TEXT, groups, prepare, preview
from tests.test_relations_api import everything


class Naming:
    def __init__(self, mode):
        self.mode = mode
        self.requests = []

    async def chat_stream(self, messages, json_output):
        assert json_output
        payload = json.loads(messages[-1]["content"])
        self.requests.append(payload)
        rows = [dict(id=i["id"], quote="损失曲线", reason="对比不同步长") for i in payload["sources"]]
        if self.mode == "missing":
            rows.pop()
        elif self.mode == "invented":
            rows[-1]["quote"] = "并不存在的引用"
        elif self.mode == "duplicate":
            rows.append(rows[0])
        elif self.mode == "foreign":
            rows.append(dict(rows[0], id="n99"))
        elif self.mode == "malformed":
            rows[-1]["reason"] = []
        yield json.dumps({"groups": [dict(id="g1", name="优化步长实验", members=rows)]})


def model(monkeypatch, mode):
    engine = Naming(mode)
    settings = ModelProfiles.single(ModelSettings("openai", "test", "http://127.0.0.1:1111"))
    monkeypatch.setitem(app.dependency_overrides, get_relation_client, lambda: engine)
    monkeypatch.setitem(app.dependency_overrides, get_model_profiles, lambda: settings)
    return engine


def naming(draft, key):
    return dict(requestId=str(uuid.uuid4()), modelProfileId="default", expectedVersion=0,
                maxCalls=1, draftId=draft["draftId"], proposalIds=[key])


@pytest.mark.parametrize("mode", ["missing", "invented", "malformed", "foreign", "duplicate"])
async def test_changed_coverage_is_previewed_never_applied_or_expanded_implicitly(client, monkeypatch, mode):
    r, ids = await prepare(client, 3)
    engine = model(monkeypatch, mode)
    before = await everything()
    draft = await preview(client, r)
    key = draft["items"][-1]["id"]
    request = naming(draft, key)
    response = await client.post(groups(r) + "/name", json=request)
    assert response.is_success, response.text
    assert (await client.post(groups(r) + "/name", json=request)).json() == response.json()
    assert len(engine.requests) == 1 and (await client.get(path(r))).json()["groups"] == []
    candidate = response.json()["items"][-1]
    assert candidate["warning"] and candidate["id"] == key
    if mode in {"duplicate", "foreign"}:
        assert candidate["name"] == "" and candidate["reasons"] == {}
        return
    assert candidate["name"] == "优化步长实验"
    assert len(candidate["members"]) == 2 and len(candidate["excluded"]) == 1
    assert set(candidate["members"]) == set(candidate["reasons"]) == set(candidate["leaves"])
    assert set(candidate["excluded"]).isdisjoint(candidate["leaves"])
    assert set(candidate["members"] + candidate["excluded"]) == set(ids)
    data = change(draftId=response.json()["draftId"], names={key: candidate["name"]})
    expanded = dict(data, members={key: ids}, requestId=str(uuid.uuid4()))
    assert (await client.post(groups(r) + "/apply", json=expanded)).status_code == 422
    result = await client.post(groups(r) + "/apply", json=data)
    assert result.is_success, result.text
    saved = result.json()["groups"][0]
    assert set(saved["refs"]) == set(candidate["members"]) == set(saved["members"])
    assert saved["reasons"] == candidate["reasons"] and len(engine.requests) == 1
    after = await everything()
    changed = {table for table, rows in before.items() if after[table] != rows}
    assert changed == {"region_steps", "graph_views", "operation_requests"}
    assert TEXT not in str(after["graph_views"])


async def test_only_members_shown_on_the_confirmation_page_go_to_the_model(client, monkeypatch):
    r, ids = await prepare(client, 3)
    from tests.http_helpers import ask
    from tests.test_relations_api import root
    # 不发出被取消勾选的节点的任何一句话。
    fourth = await root(client, r, "备选实验", TEXT + "PRIVATE_DROP")
    await ask(client, fourth, TEXT + "PRIVATE_DROP")
    engine = model(monkeypatch, "valid")
    draft = await preview(client, r, threshold=1, depth=5)
    group = draft["items"][-1]
    key = group["id"]
    assert fourth in group["members"] and len(group["members"]) == 4
    assert "PRIVATE_DROP" in draft["sources"][fourth]["text"]
    for invalid in ({key: ids[:1]}, {key: ids[:1] * 2}, {key: ids + ["not-a-member"]}, {"unknown": ids}):
        body = dict(naming(draft, key), members=invalid)
        assert (await client.post(groups(r) + "/name", json=body)).status_code == 422
    assert not engine.requests
    response = await client.post(groups(r) + "/name", json=dict(naming(draft, key), members={key: ids}))
    assert response.is_success, response.text
    assert len(engine.requests) == 1
    material = engine.requests[0]
    assert len(material["sources"]) == 3 and len(material["groups"][0]["members"]) == 3
    assert "PRIVATE_DROP" not in json.dumps(material)
    candidate = response.json()["items"][-1]
    assert set(candidate["members"]) == set(candidate["reasons"]) == set(ids)
    body = change(draftId=response.json()["draftId"], names={key: "另一组名"}, members={key: ids[:2]})
    saved = (await client.post(groups(r) + "/apply", json=body)).json()["groups"][0]
    assert set(saved["members"]) == set(saved["refs"]) == set(ids[:2]) and not saved["reasons"]


def test_unsupported_descendant_keeps_whole_branch_out_of_this_advice():
    trees = {"a": ("a", "b"), "c": ("c",), "d": ("d",)}
    idea = Suggestion("g", list(trees), list("abcd"), 1, .4, True, [])
    sources = {k: Passage(k + "1", TEXT) for k in "abcd"}
    draft = GroupDraft("x", 1, "hash", list(trees), "terms", sources, [idea], 0, "", "default", 1, trees)
    raw = {"name": "学习率与步长", "members": [dict(id=k, quote="损失曲线", reason="优化") for k in "acd"]}
    found = _read(raw, idea, draft, {k: k for k in "abcd"})
    assert found.members == found.leaves == ["c", "d"] and found.excluded == ["a"]
    assert sorted(found.reasons) == ["c", "d"]
    with pytest.raises(ValueError):
        subset(idea, ["b", "d"], trees)


def test_trimmed_nested_groups_can_nest_or_separate_but_never_overlap_or_duplicate():
    trees = {k: (k,) for k in "abcd"}
    ideas = [Suggestion(str(i), list(keys), list(keys), 1, .4, True, []) for i, keys in enumerate(("ab", "abcd"))]
    for keep in ("ab", "bcd"):
        with pytest.raises(ValueError, match="重复或仅部分重合"):
            selections(ideas, {"0", "1"}, {"1": list(keep)}, trees)
    for keep in ("abc", "cd"):
        assert selections(ideas, {"0", "1"}, {"1": list(keep)}, trees)[1].members == list(keep)
