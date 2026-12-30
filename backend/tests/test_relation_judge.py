"""E3 在本机模拟一次真实 HTTP，核对授权、出处、方向、重放和确认。"""

import asyncio
import json
import uuid

import pytest

from domain.evidence import Evidence
from domain.relation_judge import KINDS, Selection, findings, materials
from domain.semantic import SYMMETRIC
from infra import llm_client
from tests.legacy_graph import legacy_graph_client as client
from tests.http_helpers import ask, new_region
from tests.test_model_profiles import KEY, put, route
from tests.test_profile_connections import Provider
from tests.test_relations_api import find, root, training


def _proof(node_id: str, text: str) -> Evidence:
    return Evidence(node_id, "private-" + node_id, 1, "user", 0, len(text), "v1", text)


AB = Selection("private-pair", [_proof("b", "达到上限")], [_proof("a", "没有达到")])
CD = Selection("another-pair", [_proof("c", "答复三")], [_proof("d", "答复四")])


def label(kind="similar", **changes):
    return dict({
        "kind": kind, "direction": "symmetric" if kind in SYMMETRIC else "leftToRight",
        "leftRefs": ["p1l1"], "rightRefs": ["p1r1"], "reason": "两者要放在一起对照",
        "conditions": {"left": "本次实验", "right": "第一次实验"},
        "mechanism": "反馈导致步长跨过目标", "component": "本层的激活函数", "usage": "用作训练的更新规则",
    }, **changes)


def response(*labels):
    return {"pairs": [{"pairId": "p1", "relations": labels or []}]}


def parse(*labels):
    row, = findings([AB], {"pairs": [{"pairId": "p1", "relations": list(labels)}]})
    return row


def test_every_kind_requires_real_quotes_and_correct_direction_even_when_symmetric_ids_are_swapped():
    row = parse(*(label(kind, strength=.65) for kind in KINDS))
    assert row.judged and len(row.labels) == 9
    for result in row.labels:
        idea = result.idea
        assert result.strength == .65
        assert idea.from_id == result.left[0].node_id == ("a" if idea.kind in SYMMETRIC else "b")
        assert idea.to_id == result.right[0].node_id != idea.from_id
        if idea.kind == "contradiction":
            assert (idea.from_condition, idea.to_condition) == ("第一次实验", "本次实验")
    inverse = parse(label("causal", direction="rightToLeft")).labels[0]
    assert inverse.idea.from_id == "a" and inverse.idea.from_condition == "第一次实验"
    assert "激活函数" in parse(label("component")).labels[0].idea.reason
    assert "更新规则" in parse(label("application")).labels[0].idea.reason


@pytest.mark.parametrize("bad", [
    label("unknown"), label("application", usage=""), label("component", component=None),
    label("causal", mechanism=""), label("causal", conditions={"right": "条件"}),
    label("analog"), label("analogy", mechanism=""), label("contradiction", conditions={"left": "条件"}),
    label("hierarchy", direction="symmetric"), label("similar", direction="leftToRight"),
    label(leftRefs=None), label(rightRefs=[]), label(leftRefs=["p2l1"]), label(rightRefs=["p1l1"]),
    label(leftRefs=["p1l1", "p1l1"]), label(reason="  "), label(reason="长" * 501), label(strength=1.5),
    label(strength=True), label(strength=float("nan")), label(direction={}), label("causal", conditions=[]),
    label(reason="非法控制\u0000字符"), label(reason="非法代理\ud800字符"), label("causal", mechanism="隐藏\u202e文本"),
    {"kind": []}, None, "text",
])
def test_missing_invalid_or_forged_fields_never_authorize_a_relation(bad):
    invalid = parse(bad)
    assert not invalid.judged and invalid.reason and not invalid.labels
    assert len(parse(bad, label(), label()).labels) == 1


def test_answer_must_match_exactly_one_pair_and_may_explicitly_abstain():
    plain = materials([AB, CD])
    assert "private" not in plain and "another-pair" not in plain and "p2r1" in plain
    okay = {"pairId": "p1", "relations": [label()]}
    for abstain in ("unknown", "none"):
        skipped = {"pairId": "p2", "relations": [], "abstention": abstain}
        first, second = findings([AB, CD], {"pairs": [skipped, okay]})
        assert len(first.labels) == 1 and first.id == AB.id
        assert second.id == CD.id and second.judged and not second.labels and second.reason
    first, second = findings([AB, CD], {"pairs": [okay, okay, {"pairId": "p3", "relations": [label()]}]})
    assert not first.judged and not second.judged


async def prepare(client, provider: Provider | None = None, **settings):
    area, rate, batch, _ = await training(client)
    await root(client, area, "没选的材料", "损失曲线也会在动量很大时震荡")
    path = f"/api/v1/regions/{area['id']}/relations"
    shown = await find(client, area["id"], focusId=rate)
    item = next(p for p in shown["items"] if p["toId"] == batch)
    if provider:
        configured = await put(client, "judge", baseUrl=provider.url, **settings)
        assert configured.status_code == 200
        assert (await route(client, 1, relation="judge")).status_code == 200
        provider.reply = provider.structured = json.dumps(response(label("causal", direction="rightToLeft"), label("similar")))
    return path, item, {
        "draftId": shown["draftId"], "proposalIds": [item["id"]],
        "modelProfileId": "judge" if provider else "default", "expectedVersion": 2 if provider else 0,
        "maxCalls": 1, "requestId": str(uuid.uuid4()),
    }


async def test_no_offline_fabrication_and_no_implicit_writes(client):
    path, _, body = await prepare(client)
    result = await client.post(path + "/analyze", json=body)
    assert result.status_code == 200
    data = result.json()
    assert data["calls"] == data["judged"] == 0 and data["total"] == 1
    assert data["items"][0]["relations"] == [] and data["items"][0]["reason"]
    assert (await client.get(path)).json() == []


async def test_only_the_authorized_quotes_are_sent_once_the_user_selects_each_independent_judgment(client):
    async with Provider() as provider:
        path, original, body = await prepare(client, provider)
        first = await client.post(path + "/analyze", json=body)
        assert first.status_code == 200 and KEY not in first.text, first.text
        result = first.json()
        assert result["calls"] == result["judged"] == result["total"] == 1
        assert result["draftId"] != body["draftId"]
        reverse, similar = result["items"][0]["relations"]
        assert reverse["proposalId"] != similar["proposalId"]
        assert reverse["fromId"] == original["toId"] and reverse["toId"] == original["fromId"]
        assert reverse["evidence"]["from"] == original["evidence"]["to"] and reverse["strength"] is None
        assert (await client.get(path)).json() == []
        assert (await client.post(path + "/analyze", json=body)).json() == result
        assert len(provider.calls) == 1
        _, _, payload = provider.calls[0]
        assert payload["model"] == "model-b"
        prompt, batch = payload["messages"]
        assert prompt["content"].startswith("RELATION_JUDGE_JSON\n")
        for forbidden in ("没选的材料", "动量很大", "无关", "别的内容", original["fromId"], original["toId"], KEY):
            assert forbidden not in batch["content"]
        pair, = json.loads(batch["content"])["pairs"]
        assert pair == {"pairId": "p1", **{
            alias: [{"id": key, "quote": original["evidence"][side][0]["quote"]}]
            for alias, key, side in (("left", "p1l1", "from"), ("right", "p1r1", "to"))
        }}
        repeated = await client.post(path + "/analyze", json={
            **body, "requestId": str(uuid.uuid4()), "draftId": result["draftId"],
            "proposalIds": [reverse["proposalId"], similar["proposalId"]],
        })
        assert repeated.status_code == 422 and "同一对节点" in repeated.text
        for suggestion in (reverse, similar):
            save = {k: v for k, v in suggestion.items() if k not in ("evidence", "strength")}
            save.update(draftId=result["draftId"], requestId=str(uuid.uuid4()))
            kept = await client.post(path, json=save)
            assert kept.status_code == 200 and kept.json()["method"] == "model-v1"
            assert kept.json()["evidence"] == suggestion["evidence"]
        assert len((await client.get(path)).json()) == 2 and len(provider.calls) == 1


async def test_batch_budget_draft_profile_and_scope_are_checked_before_any_call(client):
    async with Provider() as provider:
        path, item, body = await prepare(client, provider, inputBudget=128)
        cases = [
            (422, {"proposalIds": []}), (422, {"proposalIds": [item["id"]] * 9}),
            (422, {"proposalIds": [item["id"]] * 2}), (422, {"maxCalls": 2}),
            (422, {"maxCalls": True}), (422, {"evidence": ["其他内容"]}),
            (422, {"proposalIds": [item["id"], "forged"]}), (409, {"draftId": "gone"}),
            (409, {"expectedVersion": 3}), (409, {"modelProfileId": "default"}), (422, {}),
        ]
        for code, edit in cases:
            attempt = {**body, **edit, "requestId": str(uuid.uuid4())}
            reply = await client.post(path + "/analyze", json=attempt)
            assert reply.status_code == code, reply.text
            if not edit:
                assert "预算" in reply.text
        other = await new_region(client, "另一区域")
        assert (await client.post(f"/api/v1/regions/{other['id']}/relations/analyze", json=body)).status_code == 409
        await ask(client, item["fromId"], "添加新的问题")
        stale = await client.post(path + "/analyze", json={**body, "requestId": str(uuid.uuid4())})
        assert stale.status_code == 409 and stale.json()["detail"]["code"] == "draft_changed"
        assert provider.calls == []


async def test_late_model_result_cannot_publish_after_content_changes(client):
    async with Provider() as provider:
        path, item, body = await prepare(client, provider)
        provider.pause.clear()
        task = asyncio.create_task(client.post(path + "/analyze", json=body))
        await asyncio.wait_for(provider.requested.wait(), 3)
        assert (await client.post(path + "/analyze", json=body)).status_code == 409
        await ask(client, item["fromId"], "判断过程中有人添加了问题")
        provider.pause.set()
        result = await task
        assert result.status_code == 409 and result.json()["detail"]["code"] == "draft_changed"
        assert len(provider.calls) == 1 and (await client.get(path)).json() == []


async def test_non_json_keeps_the_original_for_manual_review_and_replay_does_not_spend_again(client):
    async with Provider() as provider:
        path, item, body = await prepare(client, provider)
        provider.reply = provider.structured = "损坏的回答"
        for _ in range(2):
            result = (await client.post(path + "/analyze", json=body)).json()
            assert result["calls"] == 1 and result["judged"] == 0
            assert not result["items"][0]["relations"] and result["items"][0]["reason"]
        save = {"draftId": body["draftId"], "proposalId": item["id"], "requestId": str(uuid.uuid4()),
                "fromId": item["fromId"], "toId": item["toId"], "kind": "similar", "reason": "我核对了原话"}
        assert (await client.post(path, json=save)).status_code == 200
        assert len(provider.calls) == 1


async def test_rejected_structured_mode_cannot_exceed_the_confirmed_single_call(client, monkeypatch):
    async with Provider() as provider:
        path, _, body = await prepare(client, provider)
        monkeypatch.setattr(llm_client, "_JSON_MODE", {provider.url[:-3]})
        provider.status = 400
        result = await client.post(path + "/analyze", json=body)
        assert result.status_code == 502 and KEY not in result.text
        assert len(provider.calls) == 1 and "response_format" in provider.calls[0][2]
