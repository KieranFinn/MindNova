"""预览许可与最终可落盘的槽位相同，流式元数据不改变协议中的正文。"""

import json

import pytest

from domain.figure_blocks import blocks, MAX_BYTES
from domain.figure_preview import FigurePreview
from domain.figure_specs import parse_body
from tests.http_helpers import new_region
from tests.test_inline_figures import chat, fence, figures, key, response, route


@pytest.mark.parametrize("eol", ["\r", "\n", "\r\n"])
@pytest.mark.parametrize("chunk_size", [1, 3, 7, 23, 512, 4000])
@pytest.mark.parametrize("custom", [True, False])
def test_permission_same_as_commit_across_every_kind_of_chunk(eol, chunk_size, custom):
    raw = (
        "开头\n~~~~" + fence("solar") + "~~~~\n````python" + fence("gradient") + "````\n"
        + fence("gradient") + fence("custom", js="circle(w/2,h/2,a,1);") + fence("patch", params={"a": 1})
        + fence("custom", js="bad();") + fence("function", expression="sin(x)") + fence("network", nodes=["模型"])
        + fence("solar") + fence("chart", values=[1, 2]) + fence("neural") + "结束。"
    ).replace("\n", eol)
    scanner = FigurePreview(custom)
    slots = []
    for pos in range(0, len(raw), chunk_size):
        slots.extend(scanner.feed(raw[pos:pos + chunk_size]))
    slots.extend(scanner.feed("\n"))
    assert slots == [part.slot for part in blocks(raw) if part.slot < 8 and parse_body(part.body, custom=custom)]
    assert slots == ([0, 1, 4, 6, 7] if custom else [0, 4, 6, 7])


def test_not_ready_until_line_terminated_and_very_long_lines_stop_preview():
    p = FigurePreview(True)
    assert not p.feed(fence("solar").rstrip())
    assert not p.feed("x\n")
    assert not p.feed("```\n")
    assert p.feed(fence("solar")) == (1,)
    assert p.feed(fence("gradient").rstrip()) == ()
    assert p.feed("\n") == (2,)
    assert not p.feed("x" * (MAX_BYTES + 3))
    assert not p.feed(fence("neural"))


@pytest.mark.parametrize("prompt,mode,expected", [
    ("请画自定义交互图", "auto", [0, 3, 4]), ("演示太阳系", "auto", [0, 4]),
    ("请画自定义交互图", "off", []), ("只要文字说明梯度下降", "auto", []), ("早上好", "auto", []),
])
async def test_sse_slots_and_stored_anchors_agree(client, prompt, mode, expected):
    node = (await new_region(client))["rootNodeId"]
    raw = ("前文" + fence("solar") + fence("patch", params={"a": 1}) + fence("custom", js="bad();")
           + fence("custom", js="circle(w/2,h/2,a,1);") + "后文" + fence("gradient").rstrip())
    response(raw)
    result = await chat(client, node, prompt, figures=mode)
    events = [json.loads(line[6:]) for line in result.text.splitlines() if line.startswith("data: ")]
    assert "".join(e.get("text", "") for e in events) == raw
    assert [i for e in events for i in e.get("readyFigures", [])] == expected
    if expected:
        assert 0 in next(e["readyFigures"] for e in events[:-1] if "readyFigures" in e)
        assert events[-1]["readyFigures"] == [4]
    assert sorted(item["anchors"][0]["slot"] for item in await figures(client, node)) == expected


async def test_legacy_stream_has_no_metadata(client):
    node = (await new_region(client))["rootNodeId"]
    response("继续观察" + fence("neural"))
    result = await client.post(route(node) + "/messages", json={"content": "演示神经网络", "request_id": key()})
    assert "readyFigures" not in result.text and "[DONE]" in result.text
