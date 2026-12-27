"""密集分叉、跨层连线和宽字符的布局回归。"""

from itertools import combinations

import pytest

from domain.datetime_utils import utc_now
from domain.diagram_candidates import find_candidates, local_spec, sources
from domain.diagram_render import export_html, layout, wrap
from domain.evidence import Turn
from domain.message import Message


def assert_separate(plan):
    for box in plan["boxes"]:
        assert 0 < box["x"] < box["x"] + box["width"] < plan["width"]
        assert 0 < box["y"] < box["y"] + box["height"] < plan["height"]
    for a, b in combinations(plan["boxes"], 2):
        assert (a["x"] + a["width"] < b["x"] or b["x"] + b["width"] < a["x"]
                or a["y"] + a["height"] < b["y"] or b["y"] + b["height"] < a["y"])


def test_skip_edge_routes_outside_intermediate_boxes_and_keeps_label_in_text():
    spec = local_spec("工序", "flow", {"m1": "1. 准备\n2. 复核\n3. 执行"})
    spec["edges"].append({"from": "p1", "to": "p3", "label": "可跳过复核"})
    plan = layout(spec)
    assert_separate(plan)
    bypass = plan["wires"][-1]
    mid = plan["boxes"][1]
    outside_x = int(bypass["path"].split("H")[1].split()[0])
    assert mid["x"] + mid["width"] < outside_x < plan["width"]
    assert not bypass["label"]
    assert "可跳过复核" in export_html(spec)


@pytest.mark.parametrize("count", [4, 5, 10, 11])
def test_many_siblings_fit_without_shrinking_a_whole_line_of_cards(count):
    labels = [f"项目{i}" + "文字" * (2 * i) for i in range(count)]
    spec = local_spec("结构", "hierarchy", {"m1": "部件包括" + "、".join(labels)})
    plan = layout(spec)
    assert len(plan["boxes"]) == count + 1 and len(plan["wires"]) == count
    assert_separate(plan)
    assert plan["width"] <= 550
    assert min(box["y"] for box in plan["boxes"][1:]) > plan["boxes"][0]["y"]
    for wire, target in zip(plan["wires"], plan["boxes"][1:]):
        end = int(wire["path"].rsplit("H", 1)[1])
        assert end in {target["x"], target["x"] + target["width"]}


@pytest.mark.parametrize("count", [2, 3, 7, 12])
def test_radial_does_not_overlap_or_leave_blank_side_panels(count):
    spec = local_spec("并读", "relation", {"m1": "\n".join(f"{i}. 项目{i} " + "文" * i for i in range(count))})
    plan = layout(spec)
    assert_separate(plan)
    assert min(box["x"] for box in plan["boxes"]) <= 24
    assert plan["width"] - max(box["x"] + box["width"] for box in plan["boxes"]) <= 24


def test_even_wide_latin_and_combined_graphemes_stay_inside_boxes():
    sample = "WM" * 32
    assert "".join(wrap(sample)) == sample and max(map(len, wrap(sample))) <= 11
    for unit in ["e\u0301", "👩🏽‍🔬", "🇨🇳", "🧑‍💻"]:
        rows = wrap(unit * 9, width=3)
        assert all(row.replace(unit, "") == "" for row in rows)
        assert "".join(rows) == unit * 9


def test_structured_question_is_searchable_if_finished_reply_is_brief():
    question = Message("q", "n", "user", "1. 准备\n2. 复核", utc_now())
    answer = Message("a", "n", "assistant", "可以。", utc_now())
    options = find_candidates("步骤", sources([Turn("q", question, answer)]), False, set())
    assert options and options[0].type == "flow"
    assert [ref.message_id for ref in options[0].refs] == ["q"]


def test_markdown_comparison_preserves_row_and_column_order():
    table = "| 模式 | 可离线 | 着重于 |\n|:---|---:|:---:|\n| 甲 | 是 | 精简 |\n| 乙 | 否 | 覆盖 |"
    spec = local_spec("比较", "comparison", {"m1": table})
    assert spec["columns"] == ["模式", "可离线", "着重于"]
    assert [item["label"] for item in spec["items"]] == ["甲", "乙"]
    assert spec["items"][1]["cells"] == ["否", "覆盖"] and layout(spec) is None
    assert "<table" in export_html(spec)
