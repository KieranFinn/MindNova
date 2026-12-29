"""只使用合成的回答和本机测试模型，覆盖选区的来源、边界及预算。"""
from datetime import datetime, timezone
from uuid import uuid4
import json

import pytest

from app.deps_study import get_embedded_intent
from app.main import app
from domain.intent import Plan, Prediction
from domain.message import Message
from services.answer_context import Material
from services.intent_selection import SelectionMismatch, SelectionPreview, locate_selection, verify_selection
from services.errors import ConflictError
from services.local_prompt import LocalPrompt
from services.tokens import CharTokenEstimator
from tests.http_helpers import new_region
from tests.test_embedded_intent import activate, store
from tests.test_intent import COMPLETION, QUESTION, ROOT, Model, request, turn, use_model


def saved(answer):
    return Message("answer", "local", "assistant", answer, datetime.now(timezone.utc))


TABLE = """| 项目 | **数量** | 条件 |
| :-- | ---: | :--: |
| 一 | 2 | `v > 0` |
| 二 | 4 | [示例](https://example.invalid/hidden) |
| 三 | 8 | 保留 \\| 符号 |"""
SELECTED = "项目\t数量\t条件\n一\t2\tv > 0\n二\t4\t示例\n三\t8\t保留 | 符号"


@pytest.mark.parametrize("answer,selection", [
    (TABLE, SELECTED),
    (TABLE, "2\tv > 0\n二\t4"),
    (TABLE, "项目\n数量\n条件\n一\n2\nv > 0"),
    ("1. **观察**影子\n2. 改变角度\n   - 记录 *位置*\n   - 观察`a_b`", "观察影子\n改变角度\n记录 位置\n观察a_b"),
    ("- [x] 物体\n- [ ] 光源", "物体\n光源"),
    ("## 角度\n\n> 移动 &amp; 测量\n\n~~~js\nif (x > 2) {\n  x *= 2;\n}\n~~~", "角度\n移动 & 测量\nif (x > 2) {\n  x *= 2;\n}"),
    ("代码\n\n```python\n# 示例\nx_y = a * b\n```", "# 示例\nx_y = a * b"),
    ("A &amp; B\n\n~~原来~~的结论", "A & B\n原来的结论"),
])
def test_rendered_fragment(answer, selection):
    assert selection in verify_selection(saved(answer), selection)


@pytest.mark.parametrize("selection", [
    "一\t2\tv > 0\n三\t8", "三\t8\n一\t2", "一\t100\tv > 0", "v 0", "example.invalid/hidden",
    "不属于回答的手写草稿", "\t", "私有协议片段", "隔离脚本内容", "私有网页内容", "内部图层",
])
def test_other_ranges_operators_and_programs_cannot_be_injected(selection):
    message = saved(TABLE + '\n\n```mindnova\n私有协议片段\n```\n\n```html\n<script>隔离脚本内容</script>\n```'
                    '\n\n<html>私有网页内容</html>\n\n<svg><text>内部图层</text></svg>')
    with pytest.raises(SelectionMismatch):
        verify_selection(message, selection)


async def sample(client, answer):
    region = await new_region(client)
    node = region["rootNodeId"]
    return node, await turn(client, node, region["id"], QUESTION, answer)


async def test_matching_precedes_budget_and_sse_hides_rejected_contents(client):
    selection = "开头" + "比较光的方向与强度。" * 1000 + "结尾"
    node, body = await sample(client, selection)
    model = Model({"completion": COMPLETION, "branches": []})
    use_model(model)
    bad = selection[:5300] + "并未授权的内容" + selection[5300:]
    args = {**body, "mode":"branch", "withDirections":True, "window":4096}
    rejected = await client.post(ROOT+node+"/intent", json=dict(args,selection=bad), headers={"accept":"text/event-stream"})
    assert "intent_selection_mismatch" in rejected.text and "并未授权" not in rejected.text
    assert not model.calls
    params = dict(args, requestId=str(uuid4()), selection=selection)
    for _ in range(2):
        resp = await request(client, node, params)
        assert resp.status_code == 200 and resp.json()["completion"] == COMPLETION
    assert len(model.calls) == 1
    system,data = model.calls[0]
    assert data["selection"].startswith("开头") and data["selection"].endswith("结尾")
    assert "〔节选〕" in data["selection"]
    user = json.dumps(data,ensure_ascii=False,separators=(",",":"))
    assert CharTokenEstimator().estimate_messages([{"content":system},{"content":user}]) <= 4096


async def test_actual_tables_with_embedded_transport(client, store):
    node, body = await sample(client, TABLE)
    model = Model({"completion": "不应该调用"})
    use_model(model)
    local = await activate(store)
    app.dependency_overrides[get_embedded_intent] = lambda: local
    extra = dict(localRevision=local.choice.revision, mode="branch", selection=SELECTED)
    reply = await request(client, node, body, **extra)
    assert reply.status_code == 200
    assert local.runtime.calls[0][2]["Selection"] == SELECTED
    assert len(local.runtime.calls) == 1 and not model.calls


def test_native_resizes_only_after_token_feedback():
    selection = "开头" + "数据比较\n" * 3000 + "结尾"
    material = Material(QUESTION, "前一句\n"+selection+"\n后一句", "id", "rev", None, ())
    prompt = LocalPrompt("branch", material, selection, False, Plan(window=4096))
    full = json.loads(prompt.request()["user"])
    assert full["Selection"] == selection and full["Nearby"] == "前一句\n〔选区〕\n后一句"
    less = json.loads(prompt.request(.2)["user"])["Selection"]
    assert len(less) < len(selection) and less.startswith("开头") and less.endswith("结尾")


def test_header_and_cell_use_different_context_and_boundaries():
    answer = saved("项目不应当被误认为表头。\n\n" + TABLE + "\n\n## 下文\n不应传入")
    visible, header = locate_selection(answer, "项目", 1)
    assert header.kind == "表头对应列" and header.detail == "一\n二\n三"
    material = Material(QUESTION, visible, "id", "rev", None, ())
    sent = json.loads(LocalPrompt("branch", material, "项目", False, focus=header).request()["user"])
    assert sent["Selection"] == "项目：\n一\n二\n三" and "Nearby" not in sent
    assert "下文" not in str(sent) and "条件" not in str(sent)
    assert not locate_selection(answer, "项目", 0)[1].kind
    with pytest.raises(SelectionMismatch):
        locate_selection(answer, "项目", 2)
    cell = locate_selection(answer, "示例")[1]
    assert cell.kind == "选中行" and "数量：4" in cell.detail and "条件：示例" in cell.detail
    assert "hidden" not in cell.detail and "数量：8" not in cell.detail


def test_selected_heading_has_nested_section_only_and_scales():
    section = "一段" * 1200 + "\n\n### 二级标题\n- 观察\n- 最后一项\n\n```html\n隐藏代码\n```\n\n"
    answer = saved("前面内容\n\n## **第一部分**\n" + section + "## 另一部分\n不应传入")
    visible, focus = locate_selection(answer, "第一部分")
    assert focus.kind == "标题下的内容"
    assert all(s in focus.detail for s in ["一段","二级标题","最后一项"])
    assert all(s not in focus.detail for s in ["前面内容","另一部分","不应传入","隐藏代码"])
    mat = Material(QUESTION, visible, "id", "rev", None, ())
    prompt = LocalPrompt("branch", mat, "第一部分", False, focus=focus)
    small = json.loads(prompt.request(.12)["user"])
    assert "最后一项" in small[focus.kind] and len(small[focus.kind]) < len(focus.detail)


async def test_repeated_header_bound_to_actual_table_via_http(client, store):
    first = "| 分区 | 长度 |\n|--|--|\n| A | 12 |\n\n"
    second = "| 分区 | 长度 |\n|--|--|\n" + "\n".join(f"| 区段{i} | {i} |" for i in range(1, 9))
    node, body = await sample(client, first + second)
    model = Model({"completion":"不得调用"})
    use_model(model)
    local = await activate(store)
    app.dependency_overrides[get_embedded_intent] = lambda: local
    args = dict(localRevision=local.choice.revision,mode="branch",selection="分区",
                selectionOccurrence=1,withDirections=True,limit=None)
    resp = await request(client,node,body,**args)
    assert resp.status_code == 200
    sent = local.runtime.calls[0][2]["Selection"]
    assert "A" not in sent and sent.splitlines()[1:] == [f"区段{i}" for i in range(1,9)]
    other = dict(args,selectionOccurrence=2,requestId=str(uuid4()))
    assert 400 <= (await request(client,node,body,**other)).status_code < 500
    assert len(local.runtime.calls) == 1 and not model.calls


def test_only_newest_selection_can_supply_preview_or_inheritance():
    slot = SelectionPreview()
    a = slot.begin()
    b = slot.begin()
    slot.finish(b,"r",Prediction("b"),"visible",("local","允许继承"))
    slot.finish(a,"r",Prediction("a"),"old",("local","旧内容"))
    assert slot.recall("r","b").id == "b"
    assert slot.background("r","visible") == ("local","允许继承")
    assert not slot.background("other","visible") and not slot.background("r","old")
    slot.begin()
    with pytest.raises(ConflictError):
        slot.recall("r","b")
    assert not slot.background("r","visible")


async def test_select_a_b_recall_old_receipt_never_calls_again(client):
    node, body = await sample(client, TABLE)
    model = Model({"completion":COMPLETION,"branches":[]})
    use_model(model)
    a = dict(body, mode="branch",selection="项目")
    b = dict(a, selection="条件",requestId=str(uuid4()))
    for params in (a,a,b,b):
        assert (await request(client,node,params)).status_code == 200
    expired = await request(client,node,a)
    assert expired.status_code == 409 and "preview_expired" in expired.text
    assert len(model.calls) == 2


@pytest.mark.parametrize("mode,cap", [("branches", 2), ("branch", None)])
def test_column_predicts_only_requested_fields(mode, cap):
    visible, focus = locate_selection(saved(TABLE), "项目")
    mat = Material(QUESTION, visible, "id", "rev", None, ())
    plan = Plan(with_directions=mode == "branch", limit=cap)
    req = LocalPrompt(mode, mat, "项目", False, plan, focus=focus).request()
    assert req["limit"] == cap and "逐行读取" in req["system"]
    assert ("completion" in req["system"]) == ("关注整体联系" in req["system"]) == (mode == "branch")
    assert "只问这一项" in req["system"]
    assert ("数量不限" if cap is None else "生成至多2个节点") in req["system"]
    with_study = LocalPrompt(mode, mat, "项目", False, plan, focus=focus,
                             basis={"练习反馈":[{"观察":"近期纠正"}]}).request()
    assert "不提及作答" in with_study["system"] and "background 填 null" in with_study["system"]
