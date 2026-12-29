"""纯内存图解入口，核对参数确实作用于可见几何，旧版本与来源不被覆盖。"""
import json
import math
from unittest.mock import AsyncMock

import pytest

from domain.evidence import content_revision
from domain.figure_blocks import ANSWER_SLOT, excerpt, prose
from domain.figure_specs import normalize
from domain.figures import Anchor, Figure, valid_state
from domain.datetime_utils import utc_now
from domain.message import Message
from domain.model_profiles import ModelProfile
from domain.model_settings import ModelSettings
from domain.node import Node
from domain.scene_math import Compiler
from domain.scene_spec import normalize_scene
from services.answer_context import Source, material_for, model_input
from services.errors import ConflictError


def _scene(parent_opacity=1, child_opacity=1):
    return {
        "kind": "scene", "title": "升降机构", "guide": "观察高度和位移", "duration": 8,
        "controls": [{"key": "lift", "label": "升降速度", "min": .5, "initial": 1, "max": 2}],
        "objects": [
            {"id": "frame", "type": "group", "opacity": parent_opacity},
            {"id": "block", "name": "滑块", "type": "box", "parent": "frame", "opacity": child_opacity,
             "pos": [0, "lift * t", 0]},
            {"id": "base", "name": "底座", "type": "cylinder"},
        ],
    }


def test_invisible_motion_is_not_a_playable_scene():
    for opacity in [0, .001, -1]:
        with pytest.raises(ValueError, match="静态结构"):
            normalize_scene(_scene(opacity))
    with pytest.raises(ValueError, match="静态结构"):
        normalize_scene(_scene(.02, .02))
    changing_parent = _scene(1, 0)
    changing_parent["objects"][0]["rot"] = ["lift*t", 0, 0]
    with pytest.raises(ValueError, match="静态结构"):
        normalize_scene(changing_parent)


@pytest.mark.parametrize("gate", ["step(0.8,p)", "step(0.95,p)", "step(1,p)"])
def test_control_can_change_only_the_last_step(gate):
    raw = _scene()
    raw["objects"][1]["pos"] = ["t", f"lift * {gate}", 0]
    scene = normalize_scene(raw)
    assert [control["key"] for control in scene["controls"]] == ["lift"]
    assert normalize_scene(scene, stored=True) == scene


def test_playback_alone_does_not_make_a_noop_control_valid():
    raw = _scene()
    raw["objects"][1]["pos"] = ["t", "lift * 0", 0]
    with pytest.raises(ValueError, match="调节器没有改变"):
        normalize_scene(raw)


def test_child_and_parent_motion_share_visible_controls_and_recompile_for_restore():
    raw = _scene(.5)
    raw["controls"].append({"key": "bias", "label": "底座位置", "min": -5, "max": 5})
    raw["objects"].append({"id": "shadow", "type": "group", "opacity": 0})
    raw["objects"].append({"id": "hidden", "type": "box", "parent": "shadow", "pos": ["bias", 0, 0]})
    spec = normalize_scene(raw)
    assert [x["key"] for x in spec["controls"]] == ["lift"]
    assert [x["key"] for x in normalize_scene(raw, stored=True)["controls"]] == ["lift", "bias"]
    assert normalize_scene({**spec, "programs": {"fake": ["$bad"]}}, stored=True) == spec
    visible_parent = _scene()
    visible_parent["objects"][1].pop("pos")
    visible_parent["objects"][0]["rot"] = [0, "lift * t", 0]
    assert normalize_scene(visible_parent)["controls"][0]["key"] == "lift"


def test_review_replaces_draft_and_keeps_real_anchor():
    spec = normalize_scene(_scene())
    saved = Figure("one", "node", 1, 1, spec, {}, (Anchor("answer", ANSWER_SLOT, 1),))
    draft_state = valid_state(spec, {"params": {"lift": 1.2}, "time": 2.25})
    draft = saved.edit("draft", draft_state)
    changed = {**spec, "title": "修订后的装置"}
    repair = draft.edit("repair", {}, replacement=changed)
    assert repair.anchors == saved.anchors and repair.version == 2 and repair.revision == 3
    assert repair.state == {} and repair.spec == changed


def test_figure_implementation_is_removed_before_slicing_an_answer():
    page = "问题背景\n```mindnova\n图形内部字段\n```\n实际结论"
    message = Message("answer", "node", "assistant", page, utc_now())
    anchor = page.index("图形")
    assert not excerpt(message, anchor, anchor + 4)
    assert excerpt(message, anchor, len(page)) == "实际结论"
    assert len(prose(page, preserve_offsets=True)) == len(page)
    assert prose(page) == "问题背景\n〔交互图示〕\n实际结论"


@pytest.mark.asyncio
async def test_only_visible_turns_up_to_the_target_go_into_the_illustration():
    stamp = utc_now()
    source = Node.create_root("root", "region")
    child = Node("focus", "region", "root", "取材", 1, stamp, "root-2")
    sibling = Node("other", "region", "root", "另一路", 1, stamp, "root-2")
    index = {node.id: node for node in (source, child, sibling)}
    nodes, messages, tasks = AsyncMock(), AsyncMock(), AsyncMock()
    nodes.get_by_id.side_effect = lambda key, **_: index[key]
    nodes.get_by_region.return_value = list(index.values())
    rows = {
        "root": ["早期问题", "已知条件", "后续", "分支之后"],
        "focus": ["怎么理解？", "需要的解释\n```mindnova\n内部参数\n```", "后来", "未来回答"],
        "other": ["旁支", "无关内容"],
    }
    by_id = {f"{k}-{i}": Message(f"{k}-{i}", k, "user" if i % 2 else "assistant", s, stamp, i)
             for k, row in rows.items() for i, s in enumerate(row, 1)}
    messages.get_by_id.side_effect = by_id.get
    messages.answer_positions.return_value = {"root-2": ("root", 2)}
    messages.completed_in.side_effect = lambda limits: {
        key: [row for row in by_id.values() if row.node_id == key and row.seq <= last]
        for key, last in limits.items()
    }
    tasks.get.return_value = None
    changed = ("内容发生变化", "changed")
    target = Source(child.id, child.region_id, "focus-2", content_revision(rows["focus"][1]))
    data = await material_for(target, nodes, messages, tasks, changed)
    prompt = model_input(data, ModelProfile("local", "示例", ModelSettings("fake", "", "")), "图解", {})
    assert json.loads(prompt[-1]["content"]) == {
        "history": [{"question": "早期问题", "answer": "已知条件"}],
        "target": {"question": "怎么理解？", "answer": "需要的解释\n〔交互图示〕"},
    }
    messages.answer_positions.assert_awaited_once_with({"root-2"})
    messages.completed_in.assert_awaited_once_with({"root": 2, "focus": 2})
    messages.get_by_node.assert_not_awaited()
    with pytest.raises(ConflictError, match="内容发生变化"):
        await material_for(Source("focus", "region", "focus-2", "old"), nodes, messages, tasks, changed)


@pytest.mark.parametrize(("title", "expression", "expected"), [
    ("梯度迭代", "4 * (1 - 0.2 * lift) ^ floor(t)", 2.56),
    ("圆轨道投影", "3 * cos(tau * t / (8 * lift))", 0),
    ("奇次谐波", "sin(pi*t/4) + lift*sin(3*pi*t/4)/3", 2/3),
    ("带权激活", "1/(1+exp(-lift*t))", 1 / (1 + math.exp(-2))),
    ("移动曲线", "lift*t*t + 1", 5),
    ("齿轮传动", "-lift*48/16*t", -6),
    ("脉动示意", "1 + 0.2*sin(2*pi*t*lift/8)", 1.2),
    ("散热示意", "3 * exp(-lift*t)", 3 * math.exp(-2)),
])
def test_different_topics_use_the_same_declarative_scene(title, expression, expected):
    raw = _scene()
    raw["title"] = title
    raw["objects"][1]["pos"][1] = expression
    spec = normalize(raw)
    assert spec["kind"] == "scene"
    compiler = Compiler(programs=spec["programs"])
    formula = next(item for item in spec["objects"] if item["id"] == "block")["pos"][1]
    assert compiler.calculate(formula, {"lift": 1, "t": 2}) == pytest.approx(expected)
    assert normalize(spec, stored=True) == spec


@pytest.mark.parametrize(("kind", "nodes", "edges"), [
    ("network", ["测量", "速度", "距离", "时间"], [[0, 1], [1, 2], [1, 3]]),
    ("flow", ["取中点", "比较", "命中", "缩小区间"], [[0, 1], [1, 2], [1, 3], [3, 0]]),
])
def test_relationship_and_algorithm_edges_survive_round_trip(kind, nodes, edges):
    spec = normalize(dict(kind=kind, nodes=nodes, edges=edges))
    assert normalize(spec, stored=True) == dict(kind=kind, nodes=nodes, edges=edges)
    with pytest.raises(ValueError, match="连线"):
        normalize({**spec, "edges": [[1, len(nodes)]]})
