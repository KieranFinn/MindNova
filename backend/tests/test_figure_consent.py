"""解释不改值，点名只调一项时服务端也要校验模型返回的每个字段。"""
import pytest

from domain.figure_scope import commands, fields
from tests.http_helpers import new_region
from tests.test_inline_figures import chat, fence, figures, response


@pytest.mark.parametrize("text", (
    "为什么现在出现了震荡？请根据当前学习率和曲率，算出每一步的倍率并解释收敛性。只解释，不改动，100 字以内。",
    "为什么地球质量达到原来的十倍后，对日地公转周期的影响仍然很小？仅解释，不修改，100 字以内。",
    "只解释，不调整参数。", "不修改", "不更改学习率", "不改变任何条件", "不做任何调整", "不做增减",
    "学习率调大十倍为什么会震荡？", "不要调整速率，保持原图", "只分析怎样改变参数", "不放大", "不重置",
    "如果把地球质量调到 100 倍，会发生什么？", "Just explain, no changes.", "Do not adjust the learning rate.",
))
def test_read_only(text):
    assert not commands(text)


@pytest.mark.parametrize("kind,text,expected", [
    ("solar", "保留其他条件，只修改初始速度，把地球初速倍率改为 1.1。", {"velocity"}),
    ("solar", "地球质量不改，只调节初速", {"velocity"}),
    ("solar", "Set initial speed to 1.1", {"velocity"}),
    ("solar", "调整地球质量与初速", {"earthMass", "velocity"}),
    ("solar", "增加时间流速", {"speed"}),
    ("gradient", "把学习率调大十倍，保留曲率和初值。", {"rate"}),
    ("gradient", "把曲率改成 1 和学习率改为 0.5", {"rate", "curvature"}),
    ("neural", "改成权重 0.35", {"weight"}),
    ("fourier", "只把频率改为 2", {"frequency"}),
    ("function", "请把参数 a 调为 2，保持 b、c 不变", {"a"}),
    ("algorithm", "改成降序", {"direction"}),
])
def test_edit_only_requested_fields(kind, text, expected):
    assert fields(kind, commands(text)) == expected


async def test_model_cannot_smuggle_unauthorized_params(client):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, "演示三维太阳系")
    original, = await figures(client, node)
    target = {"id": original["id"], "revision": 1}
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
