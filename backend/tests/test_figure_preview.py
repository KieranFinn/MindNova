"""普通流式回答不预建图。片段的换行与切分不影响正文、槽序和最终授权。"""
import json

import pytest

from app.deps import get_llm_client
from app.main import app
from domain.figure_blocks import MAX_BYTES, MAX_FIGURES, blocks
from domain.figure_specs import parse_body
from tests.http_helpers import new_region
from tests.test_inline_figures import chat, fence, figures, illustrate, key, response, route


def stream_text(result):
    assert "event: done" in result.text and "readyFigures" not in result.text
    events = [json.loads(line[6:]) for line in result.text.splitlines() if line.startswith("data: ")]
    return "".join(e.get("text", "") for e in events)


@pytest.mark.parametrize("eol", ["\r", "\n", "\r\n"])
@pytest.mark.parametrize("chunk_size", [1, 3, 7, 23, 512, 4000])
@pytest.mark.parametrize("attached", [True, False])
async def test_permission_same_as_commit_across_every_kind_of_chunk(client, eol, chunk_size, attached):
    region = await new_region(client)
    node = region["rootNodeId"]
    original = await illustrate(client, region, "function")
    raw = (
        "开头\n~~~~" + fence("patch", params={"a": 4}) + "~~~~\n````python" + fence("chart", values=[1]) + "````\n"
        + fence("chart", values=[3]) + fence("custom", js="circle(w/2,h/2,a,1);") + fence("patch", params={"a": 2})
        + fence("custom", js="bad();") + fence("flow", nodes=["A", "B"], edges=[[0, 1]]) + fence("network", nodes=["模型"])
        + fence("chart", values=[1, 2]) + fence("chart", values=[3, 4]) + fence("chart", values=[5, 6]) + "结束。"
    ).replace("\n", eol)

    class Chunks:
        async def chat_stream(self, messages):
            for pos in range(0, len(raw), chunk_size):
                yield raw[pos:pos + chunk_size]

    app.dependency_overrides[get_llm_client] = Chunks
    focus = {"figure": {"id": original["id"], "revision": 1}} if attached else {}
    result = await chat(client, node, "只把 a 调到 2", **focus)
    visible = stream_text(result)
    saved = (await client.get(route(node) + "/messages")).json()[-1]
    assert visible == raw == saved["content"]
    assert [b.slot for b in blocks(visible) if b.slot < MAX_FIGURES and parse_body(b.body)] == [0, 4, 6, 7]
    row, = await figures(client, node)
    if attached:
        assert row["anchors"][-1] == {"messageId": saved["id"], "slot": 2, "version": 2}
        assert row["state"] == {"params": {"a": 2}} and row["id"] == original["id"]
    else:
        assert row == original


def test_incomplete_and_oversized_blocks_do_not_poison_next_slot():
    raw = fence("chart", values=[1]).rstrip() + "x\n"
    assert next(blocks(raw)).body is None
    raw += "```\n" + fence("chart", values=[2]) + "\n```mindnova\n" + "行" * (MAX_BYTES // 3 + 1) + "\n```"
    raw += fence("chart", values=[4]) + "\n```mindnova\n未完成"
    parts = list(blocks(raw))
    assert [parse_body(p.body) for p in parts] == [None, {"kind": "chart", "values": [2]}, None,
                                                {"kind": "chart", "values": [4]}, None]
    assert parts[2].body is parts[4].body is None


@pytest.mark.parametrize("prompt,mode", [
    ("请画自定义交互图", "auto"), ("演示太阳系", "auto"), ("请画自定义交互图", "off"),
    ("只要文字说明梯度下降", "auto"), ("早上好", "auto"), ("请画图", "prefer"),
])
async def test_plain_turn_does_not_authorize_model_fences(client, prompt, mode):
    node = (await new_region(client))["rootNodeId"]
    raw = ("前文" + fence("chart", values=[1]) + fence("patch", params={"a": 1}) + fence("custom", js="bad();")
           + fence("custom", js="circle(w/2,h/2,a,1);") + "后文" + fence("chart", values=[2]).rstrip())
    response(raw)
    result = await chat(client, node, prompt, figures=mode)
    assert stream_text(result) == raw
    assert not await figures(client, node)


async def test_only_first_eight_slots_can_authorize_an_update(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    record = await illustrate(client, region, "gradient")
    target = {"id": record["id"], "revision": 1}
    invalid = fence("chart", values=[1])
    valid = fence("patch", params={"rate": .4})
    for count in [8, 7]:
        raw = invalid * count + valid
        response(raw)
        result = await chat(client, node, "学习率调为 0.4", figure=target)
        assert stream_text(result) == raw
        current, = await figures(client, node)
        if count == 8:
            assert current == record
        else:
            assert current["state"] == {"params": {"rate": .4}} and current["anchors"][-1]["slot"] == 7


async def test_legacy_stream_has_no_metadata(client):
    node = (await new_region(client))["rootNodeId"]
    response("继续观察" + fence("chart", values=[3]))
    result = await client.post(route(node) + "/messages", json={"content": "演示神经网络", "request_id": key()})
    assert "readyFigures" not in result.text and "[DONE]" in result.text
    assert not await figures(client, node)
