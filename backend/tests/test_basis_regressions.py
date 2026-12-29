"""从真实 HTTP 入口核对模型输入。错误的模型判断由固定回包注入，不依赖个人数据。"""
import json
from dataclasses import asdict, replace
from uuid import uuid4

import pytest

from app.deps_study import get_embedded_intent
from app.main import app
from app.node_reviews import _apply, _read
from domain.context_policy import select_task, task_kind
from domain.node_basis import Basis, Origin
from infra.db import get_db
from infra.repositories import MessageRepository
from infra.repositories.node_basis import BasisRepository, delete_basis
from tests.http_helpers import new_region
from tests.test_node_basis import Local, RECEIVER, REV, ROOT, plan, read, send, settled, turn


@pytest.mark.parametrize("q", [
    "我还是没懂，换个生活中的例子解释一下。", "再举个例子。", "再解释一下。", "换一个说法讲讲。",
    "纠正一下，能重新分析一下这组条件吗？", "Can you explain that again with another example?",
])
def test_clarification_is_not_a_switch(q):
    previous = turn(0, q="如何判断浮力？", a="比较排开液体的重量。").target
    chosen, task, _ = select_task([previous], q, task_kind(q))
    assert task == "continue" and chosen == [previous]
    switch = "换个话题，" + q
    assert select_task([previous], switch, task_kind(switch))[:2] == ([], "new")


def test_fault_is_local_and_initial_survives_a_skipped_review():
    q = "我关心如何选择学习率。" + "比较过小和过大时的行为。" * 20 + "最后解释收敛条件。"
    a = "设起点 x=8。更新式 x=x-η*x。\n" + "讨论参数影响。" * 40 + "\n|η|趋势|\n|1<η<2|振荡收敛|\n|η>2|振荡发散|"
    first = turn(0, q=q, a=a)
    note = first.advance(plan("如何选择学习率？", question="把起点设成8，选1.5怎么样？",
                              answer="η>1时全部发散", summary="学习率超过1就发散"))
    assert note.initial == note.question and len(note.initial) <= 200 and "收敛条件" in note.initial
    assert "8" not in note.question and "1.5" not in note.question and note.topics[0].merges == 0
    assert "1<η<2|振荡收敛" in note.answer and "x=8" in note.answer and len(note.answer) <= 200
    assert "超过1就发散" not in note.summary and "η>1时" not in note.answer
    next_turn = turn(1, note, q="再举个例子。", a="换个取值。")
    updated = next_turn.advance(plan("如何选择学习率？", 1, summary=987))
    assert updated.initial == note.initial and updated.topics[-1].merges == 1 and updated.summary == note.summary
    with pytest.raises(ValueError):
        replace(next_turn, prior=updated).advance(plan(match=1))
    # 首轮整理任务失败也不可将本轮的短追问提升成最初目的。
    fresh = replace(next_turn, prior=None, history=(first.target,), origin=Origin("p","m","r"), quote="只改变步长")
    recovered = fresh.advance(plan("换成别的参数？", background="取值为99", summary="换个取值。"))
    assert recovered.initial.startswith("我关心") and recovered.question == "再举个例子。"
    assert not recovered.background and recovered.overview.known == "换个取值。"
    assert Basis.decode(asdict(recovered)) == recovered


def test_first_progress_uses_source_when_the_model_supplies_an_unasked_formula():
    fact = "在小角度下，摆长越长，周期越大。同样摆长时，摆锤质量不影响理想单摆周期。"
    state = turn(0, q="为什么单摆的摆长会影响周期？", a=fact).advance(
        plan("改变摆长有什么后果？", summary="周期与摆长成正比，即 T=2π√(L/g)。"))
    assert state.overview.known == fact and "摆长" in state.overview.goal
    again = turn(1, state, q="我还是没懂，再换个生活中的例子。", a="用秋千举例。")
    assert again.advance(plan("秋千怎么摆？", 1, summary="用秋千举例。")).summary == state.summary
    with pytest.raises(ValueError):
        again.advance({})


@pytest.mark.parametrize("original,conclusion,example,other,result,again", [
    ("为什么单摆的摆长会影响周期？", "小角度下，摆长越长，周期越大。", "长秋千往返较慢。",
     "那摆锤换成两倍重，回来会更快吗？", "同长度理想单摆的周期与摆锤质量无关。", "回到刚才摆长的问题，换个说法再讲一遍。"),
    ("光源面积如何影响半影宽度？", "光源越大，半影越宽。", "比较大灯箱和小灯泡。",
     "那屏幕向后移动，模糊区域会怎样变化？", "光源固定时，屏幕远离遮挡物会增大半影。", "回到光源面积的问题，再讲一遍。"),
])
def test_untrusted_merge_and_contradiction(original, conclusion, example, other, result, again):
    a = turn(0, q=original, a=conclusion).advance(plan(original, summary="摆长不影响周期，用户仍有很多疑问"))
    b = turn(1, a, q="我还是没懂，换个生活中的例子解释一下。",a=example).advance(plan("换个说法？",0))
    c = turn(2, b, q=other, a=result).advance(plan(original,1,cue="举例", relation="同一问题"))
    d = turn(3, c, q=again, a=conclusion).advance(plan(other,2,summary="凭空猜测用户的疑问"))
    assert d.initial == original
    assert [(item.id,item.merges) for item in d.topics] == [("q2",0),("q0",2)]
    assert [item.text for item in d.topics] == [other,original]
    assert conclusion in d.summary and result in d.summary and "疑问" not in d.summary
    assert "摆长不影响" not in d.summary


class Capture(Local):
    def __init__(self):
        super().__init__()
        self.inputs = []

    async def predict(self, prompt, *_):
        self.inputs.append(json.loads(prompt.request()["user"]))
        if prompt.mode == "branches":
            return {"branches":[{"title":"比较方法","question":"怎么记录变化？"}]}, False
        return {"completion":"变量对比" if prompt.topic == "name" else "还能怎么比较？"}, False

    async def understand(self, request, *args):
        await super().understand(request, *args)
        item = self.calls[-1]
        return plan(item["本次提问"], int(bool(item["已有问题"])), summary=item["本次回答"])


async def test_snapshot_matches_original_selection_after_more_answers(client):
    recorder = Capture()
    app.dependency_overrides[get_embedded_intent] = lambda: recorder
    region = await new_region(client, "行程")
    root = region["rootNodeId"]
    first = await send(client, root, "怎样描述行程？", "橙色小车做匀速直线运动。")
    await settled()
    middle = await send(client, root, "我还是没懂，换个生活中的例子解释一下。", "橙色小车每秒移动同样距离。")
    await settled()
    assert middle["context"]["audit"]["task"] == "continue"
    assert any(i.get("messageId") == first["id"] for i in middle["context"]["audit"]["items"])
    assert recorder.calls[-1]["已有问题"] == {"1":"怎样描述行程？"}
    source = await send(client,root,"再举个例子。","从起点出发，原先采用固定速率。")
    await settled()
    choice = dict(regionId=region["id"],modelVersion=0,localRevision=REV,
                  messageId=source["id"],revision=source["revision"],mode="branch",selection="原先采用固定速率。")

    async def capture():
        answer = await client.post(ROOT+root+"/intent",json={**choice,"requestId":str(uuid4())})
        assert answer.status_code == 200, answer.text
        return recorder.inputs[-1]

    before = await capture()
    assert before["节点"]["思考轨迹"] == [{"问题":"怎样描述行程？","合并次数":2}]
    assert "橙色小车" in before["节点"]["进展"]
    await send(client, root, "换个话题，讲讲飞船。", "紫色飞船开始加速。")
    await settled()
    assert not recorder.calls[-1]["已有问题"] and "小车" not in str(recorder.calls[-1])
    assert await capture() == before and "紫色" not in str(before)
    current = await read(root)
    async for db in app.dependency_overrides[get_db]():
        prior = await _read(db,root,source["id"],RECEIVER)
        assert prior.current and not await _apply(db,prior,plan("迟到"))
        await db.rollback()
        repo = BasisRepository(db)
        assert await repo.read(root) == current
        # 改动早期原文，已有校验值失效。回滚只作用于测试事务。
        messages = MessageRepository(db)
        original = await messages.get_by_id(first["id"])
        await messages.update(replace(original, content="更正过的来源。"))
        assert not (await _read(db,root,source["id"],RECEIVER)).prior
        await db.rollback()
        await delete_basis(db,[root])
        assert not await repo.at(root,source["seq"])
        await db.rollback()
