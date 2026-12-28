"""解释不改值，点名只调一项时服务端也要校验模型返回的每个字段。"""
import pytest

from domain.figure_intent import commands
from domain.figure_specs import normalize
from domain.figures import Figure
from services.figure_prompt import for_focus
from tests.graphics_examples import quantitative
from tests.http_helpers import new_region
from tests.test_inline_figures import chat, fence, figures, illustrate, response


@pytest.mark.parametrize("text", (
    "为什么现在出现了震荡？请根据当前学习率和曲率，算出每一步的倍率并解释收敛性。只解释，不改动，100 字以内。",
    "为什么地球质量达到原来的十倍后，对日地公转周期的影响仍然很小？仅解释，不修改，100 字以内。",
    "只解释，不调整参数。", "不修改", "不更改学习率", "不改变任何条件", "不做任何调整", "不做增减",
    "学习率调大十倍为什么会震荡？", "不要调整速率，保持原图", "只分析怎样改变参数", "不放大", "不重置",
    "如果把地球质量调到 100 倍，会发生什么？", "Just explain, no changes.", "Do not adjust the learning rate.",
))
def test_read_only(text):
    assert not commands(text)


def instruction(kind, text, labels=None):
    scene = quantitative(kind)
    for item in scene.get("controls", []):
        item["label"] = (labels or {}).get(item["key"], item["label"])
    scene.pop("review")
    return for_focus(text, Figure("id", "node", 1, 1, normalize(scene), {}, ()))


@pytest.mark.parametrize("kind,text,expected", [
    ("solar", "保留其他条件，只修改初始速度，把地球初速倍率改为 1.1。", {"velocity"}),
    ("solar", "地球质量不改，只调节初始速度", {"velocity"}),
    ("solar", "Set velocity to 1.1", {"velocity"}),
    ("solar", "调整地球质量与初始速度", {"earthMass", "velocity"}),
    ("solar", "增加时间倍率", {"speed"}),
    ("gradient", "把学习率调大十倍，保留曲率和初值。", {"rate"}),
    ("gradient", "把曲率改成 1 和学习率改为 0.5", {"rate", "curvature"}),
    ("neural", "改成权重 0.35", {"weight"}),
    ("fourier", "只把频率改为 2", {"frequency"}),
    ("function", "请把参数 a 调为 2，保持 b、c 不变", {"a"}),
    ("algorithm", "把方向改成降序", {"direction"}),
    ("gradient", "ＲＡＴＥ＝0.2，x0=2", {"rate", "x0"}),
    ("network", "把节点间距调整到 1.3", {"distance"}),
    ("network", "把节点距离调整到 1.3", {"distance"}),
    ("gradient", "调大十倍", set()),
    ("gradient", "把未知滑块调高点", set()),
    ("gradient", "Set bitrate to 0.3", set()),
    ("function", "Change data to 3", set()),
    ("gradient", "如果调大学习率会怎样？", set()),
    ("gradient", "只把学习率设为 0.3 并保持曲率不变", {"rate"}),
    ("gradient", "调大学习率但保留曲率和初值", {"rate"}),
    ("gradient", "设学习率为0.1，曲率和初值不要修改", {"rate"}),
    ("gradient", "说明学习率和曲率的区别，不要改参数", set()),
    ("gradient", "学习率保持原值但调整曲率", {"curvature"}),
    ("gradient", "把学习率改为 0.1 且曲率保持不变", {"rate"}),
    ("gradient", "把学习率调成曲率的两倍", set()),
    ("gradient", "根据学习率调整曲率", set()),
    ("gradient", "设学习率与曲率的乘积为 1", set()),
    ("gradient", "调整学习率、曲率和初值", {"rate", "curvature", "x0"}),
    ("gradient", "调整学习率和曲率并保持初值不变", {"rate", "curvature"}),
    ("gradient", "Set rate and curvature to 1", {"rate", "curvature"}),
    ("gradient", "Set rate to .2 and keep curvature at 2", {"rate"}),
    ("gradient", "Keep rate fixed and increase curvature", {"curvature"}),
    ("gradient", "Set rate to double the curvature", set()),
    ("gradient", "Set the sum of rate and curvature to 1", set()),
    ("gradient", "只改曲率和初值，学习率保持原样", {"curvature", "x0"}),
    ("gradient", "学习率和曲率保持不变但调高初值", {"x0"}),
])
def test_edit_only_requested_fields(kind, text, expected):
    item = instruction(kind, text)
    assert item.fields == expected and item.allow_patch == bool(expected)
    assert ("可改键为" in item.text) == bool(expected)


@pytest.mark.parametrize("names,text,expected", [
    ({"velocity": "initial speed"}, "Set initial speed to 1.1", {"velocity"}),
    ({"velocity": "初速"}, "地球质量不改，只调节初速", {"velocity"}),
    ({"velocity": "初速", "speed": "时间流速"}, "增加时间流速", {"speed"}),
    ({"velocity": "速度（m/s）", "speed": "运行速度"}, "把运行速度设为 2", {"speed"}),
    ({"velocity": "速度（m/s）", "speed": "运行速度"}, "把速度设为 1.2", {"velocity"}),
    ({"velocity": "速度", "speed": "速度"}, "把速度设为 1.2", set()),
    ({"velocity": "速度", "speed": "速度"}, "把 velocity 设为 1.2", {"velocity"}),
    ({"velocity": "速度 [1]"}, "把速度 [1] 改为 1", {"velocity"}),
    ({"velocity": "增益"}, "增益", set()),
    ({"velocity": "并发量", "speed": "发量"}, "把并发量设为 1", {"velocity"}),
    ({"velocity": "保持时间", "speed": "时间"}, "把保持时间调长", {"velocity"}),
    ({"velocity": "温度和压力", "speed": "压力"}, "请改温度和压力为 1", {"velocity"}),
    ({"velocity": "初速"}, "只改初速，\u0000时间倍率保持不变", {"velocity"}),
    ({"velocity": "增益"}, "把增益和时间倍率调高", {"velocity", "speed"}),
])
def test_display_names_define_scope(names, text, expected):
    assert instruction("solar", text, names).fields == expected


async def test_model_cannot_smuggle_unauthorized_params(client):
    region = await new_region(client)
    node = region["rootNodeId"]
    original = await illustrate(client, region, "solar")
    target = {"id": original["id"], "revision": 1}
    for text in ("地球质量保持原值但调整初始速度", "把初始速度调为地球质量的两倍", "只改初始速度且地球质量保持不变"):
        response("不应改动参照项。" + fence("patch", params={"earthMass": 9}))
        await chat(client, node, text, figure=target)
        assert await figures(client, node) == [original]
    response("恶意改写不应生效。" + fence("patch", params={"velocity": 1.1, "earthMass": 9}))
    await chat(client, node, "保留其他条件，只修改初始速度", figure=target)
    assert await figures(client, node) == [original]
    response("恶意补丁。" + fence("patch", params={"earthMass": 10}))
    await chat(client, node, "为什么地球质量改变会影响公转周期？仅解释，不修改。", figure=target)
    assert await figures(client, node) == [original]
    response("只改一项。" + fence("patch", params={"velocity": 1.1, "earthMass": 1}))
    await chat(client, node, "只修改初始速度到 1.1", figure=target)
    row, = await figures(client, node)
    assert row["version"] == 2 and row["state"]["params"] == {"velocity": 1.1}
    for prompt, values in [
        ("调大一些", {"earthMass": 2}),
        ("只改初始速度", {"velocity": 1.1}),
        ("只改初始速度", {"velocity": 1.2, "speed": 20}),
        ("只改初始速度", {"velocity": 1.2, "earthMass": 1.01}),
        ("只改初始速度", {"velocity": 1.2, "earthMass": True}),
    ]:
        response("保持原状。" + fence("patch", params=values))
        res = await chat(client, node, prompt, figure={**target, "revision": 2})
        assert "event: done" in res.text and await figures(client, node) == [row]
    response("调整两项。" + fence("patch", params={"earthMass": 8, "speed": .5}))
    res = await chat(client, node, "将地球质量设为8，时间倍率改为0.5", figure={**target, "revision": 2})
    final, = await figures(client, node)
    assert "event: done" in res.text and final["version"] == final["revision"] == 3
    assert final["state"]["params"] == {"velocity": 1.1, "earthMass": 8, "speed": .5}
