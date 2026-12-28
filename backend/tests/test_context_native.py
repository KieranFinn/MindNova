"""上下文选择与恢复，使用独立内存库或临时测试库，禁用远程模型。"""
from dataclasses import replace
from uuid import uuid4

import pytest

from app.deps import get_llm_client
from app.main import app
from domain.analysis import KnowledgeCard
from domain.context_policy import Restrictions
from domain.datetime_utils import utc_now
from domain.evidence import content_revision
from domain.mkl import Relation
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from domain.node_summary import NodeSummary
from domain.study import StudyChoice
from infra.repositories import KnowledgeRepository, MessageRepository, NodeRepository, NodeSummaryRepository
from infra.repositories.study import StudyRepository
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.context_estimate import ContextEstimator
from services.context_manager import ContextWindowConfig
from services.context_native import NativeContext
from services.errors import ConflictError, ContextBudgetExceeded
from services.node_summaries import MessageSummarizer
from services.study_context import StudyContext
from tests.conftest import create_region
from tests.http_helpers import new_region
from tests.test_context_manager import branch, manager, root, say  # noqa: F401


class Blocked:
    async def chat_stream(self, *_args, **_kwargs):
        raise AssertionError("不得为上下文等待模型或转交旧资料")
        yield ""


def local(db, budget=4000, version=0):
    assert db.bind.url.database == ":memory:"
    profiles = replace(ModelProfiles.single(ModelSettings("fake", "", "")), version=version)
    return NativeContext(MessageRepository(db), NodeSummaryRepository(db), MessageSummarizer(Blocked()),
                         SQLAlchemyUnitOfWork(db), NodeRepository(db), ContextWindowConfig(10, budget),
                         knowledge_repo=KnowledgeRepository(db), study=StudyContext(StudyRepository(db), profiles))


async def exchange(db, node, question, answer):
    await say(db, node, "user", question)
    return await say(db, node, "assistant", answer)


async def inspect(db, ctx, node, text, restrictions=Restrictions(), study=None):
    estimate = await ContextEstimator(ctx).estimate(node, text, study=study, restrictions=restrictions)
    current = await say(db, node, "user", text)
    result = await ctx.build(node, current.id, study=study, restrictions=restrictions)
    assert result.trace.used == estimate.used <= estimate.limit
    assert estimate.audit["items"] == result.trace.audit["items"]
    assert result.trace.audit["summaryCalls"] == 0
    await ctx.recheck_scope(node, result.trace)
    await MessageRepository(db).delete(current.id)
    return result.trace, "\n".join(m["content"] for m in result.messages)


async def test_five_and_six_short_rounds_keep_intact(db, root):
    for k in range(5):
        await exchange(db, root, f"前提{k}", f"据此得到{k+1}")
    assert (await inspect(db, local(db), root, "第六问"))[0].own_messages == 10
    await exchange(db, root, "第六问", "上一步还需一项假设")
    assert (await inspect(db, local(db), root, "继续证明"))[0].own_messages == 12
    assert (await manager(db).plan(root, "继续证明")).recent[0][0].seq == 3


async def test_long_reasoning_with_bounded_excerpt_no_truncated_negation(db, root):
    await exchange(db, root, "条件是力臂固定。", "规定距离为 2.5 mm，不得取成英寸。" + "背景材料。" * 1900 + "最后不得改变单位。")
    await exchange(db, root, "下一步呢", "用已知条件求解。")
    trace, sent = await inspect(db, local(db, 380), root, "继续上面的推导")
    assert "2.5 mm，不得取成英寸。" in sent and "最后不得改变单位。" in sent
    assert trace.shortened and trace.own_messages == 2
    assert trace.audit["localHits"] >= 2
    assert not any("背景材料" in str(v) for v in trace.audit.values())


async def test_explicit_new_topic_then_recover_without_another_subject(db, root):
    await exchange(db, root, "英语语法中的限定动词是什么", "例句中 likes 是限定动词")
    trace, sent = await inspect(db, local(db), root, "换个话题，气缸怎样压缩空气？")
    assert trace.audit["task"] == "new" and "限定动词" not in sent
    await exchange(db, root, "换个话题，气缸怎样压缩空气？", "活塞上行压缩气体。")
    trace, sent = await inspect(db, local(db), root, "回到先前的英语语法，限定动词怎么找？")
    assert "likes" in sent and "活塞" not in sent
    assert trace.audit["task"] == "resume"


async def test_unrelated_topic_private_records_and_disputed_evidence(db):
    region = await create_region(db)
    ctx, node = local(db), region.root_node_id
    fact = await exchange(db, node, "分析英语语法", "限定动词与时态")
    store = ctx.study.store
    await store.preferences(region.id, ctx.study.receiver, True, False)
    async def mark(kind, deck, op):
        return await store.record(region_id=region.id, node_id=node, message_id=fact.id, source_revision=content_revision(fact.content),
                                  kind=kind, subject_id=deck, version=1, operation_id=op,
                                  evidence={"questionId": "q2", "number": 2, "concept": "限定动词", "prompt": "私有练习 " + deck,
                                            "choice": 0, "correct": 1, "options": ["work", "works"], "assistance": "hint"})
    seq = await mark("practice.answered", "a", "1")
    await mark("practice.answered", "b", "2")
    missing, sent = await inspect(db, ctx, node, "第二题怎么做？", study=StudyChoice())
    assert not missing.study_seqs and "先问清" in sent and "私有练习" not in sent
    choice = StudyChoice("a")
    trace, sent = await inspect(db, ctx, node, "第二题怎么做？", study=choice)
    assert trace.study_seqs == (seq,) and "私有练习 a" in sent and "已看提示" in sent
    _, sent = await inspect(db, ctx, node, "换个话题，第二题的活塞怎么运动？", study=choice)
    assert "私有练习" not in sent and "限定动词" not in sent
    for scope, selected in ((Restrictions((fact.id,)), choice), (Restrictions(), replace(choice, omitted=(seq,))),
                            (Restrictions(), replace(choice, skip=True))):
        _, sent = await inspect(db, ctx, node, "第二题怎么做？", scope, selected)
        assert "私有练习" not in sent
    await mark("practice.disputed", "a", "3")
    assert not (await inspect(db, ctx, node, "第二题怎么做？", study=choice))[0].study_seqs


async def test_correction_and_units_recover_by_identity(db, root):
    await exchange(db, root, "先加一个额外按钮。", "只是提议。")
    changed = await exchange(db, root, "更正，暂时不要额外按钮，因为会增加决策成本。只在大于 25 mm 时例外。",
                             "已经否决独立按钮。" + "其余材料。" * 1000)
    await exchange(db, root, "继续", "下一步测试条件")
    for _ in range(3):
        trace, sent = await inspect(db, local(db, 340), root, "回到第2轮，为什么否决？")
        assert "暂时不要额外按钮，因为会增加决策成本。" in sent and "25 mm" in sent
        item = next(x for x in trace.audit["items"] if x["messageId"] == changed.id)
        assert item["kind"] == "excerpt" and item["ranges"]
    assert not await NodeSummaryRepository(db).list_by_node(root)


async def test_code_stays_local_until_requested_and_cannot_be_cut(db, root):
    await exchange(db, root, "做一个网页", "示例\n" + chr(96)*3 + "html\n<script>SECRET_PAGE</script>" + "内容"*600 + "\n" + chr(96)*3)
    assert "SECRET_PAGE" not in (await inspect(db, local(db), root, "下一步是？"))[1]
    assert "SECRET_PAGE" in (await inspect(db, local(db), root, "修改该网页的源代码"))[1]
    estimate = await ContextEstimator(local(db, 170)).estimate(root, "修改该网页的源代码")
    assert estimate.missing > 0
    msg = await say(db, root, "user", "修改该网页的源代码")
    with pytest.raises(ContextBudgetExceeded):
        await local(db, 170).build(root, msg.id)


async def test_branch_boundary_and_stale_summary(db, root):
    prior = await exchange(db, root, "之前", "可见条件 760 m。" + "长背景。" * 550)
    child = await branch(db, None, root, prior, "子路径")
    future = await exchange(db, root, "后来", "锚点后内容")
    await NodeSummaryRepository(db).save(NodeSummary(str(uuid4()), root, "越界摘要", 4, utc_now(), future.seq))
    ctx = local(db, 250)
    trace, sent = await inspect(db, ctx, child.id, "接着算")
    assert "可见条件 760 m" in sent and "越界摘要" not in sent and "锚点后内容" not in sent
    assert trace.audit["localHits"] > 0
    another = await ContextEstimator(local(db, 250, 7)).estimate(child.id, "接着算")
    assert another.audit["localHits"] == 0 and another.audit["modelVersion"] == 7
    await MessageRepository(db).update(replace(prior, content="本句已经更改"))
    with pytest.raises(ConflictError):
        await ctx.recheck_scope(child.id, trace)


async def test_card_item_and_source_are_different(db):
    region = await create_region(db)
    node = region.root_node_id
    answer = await exchange(db, node, "求加速度", "独立原话")
    text = "加速度随合力变化"
    await KnowledgeRepository(db).save(KnowledgeCard("card1",region.id,node,answer.id,text,text,utc_now()))
    scoped = Restrictions(items=("turn:" + answer.id,))
    trace, sent = await inspect(db, local(db), node, "加速度", scoped)
    assert trace.knowledge_ids == ("card1",) and text in sent and "独立原话" not in sent
    _, sent = await inspect(db, local(db), node, "加速度", Restrictions(items=("card:card1",)))
    assert text not in sent and "独立原话" in sent
    await NodeSummaryRepository(db).save(NodeSummary(str(uuid4()), node, "独立原话缓存", 2, utc_now(), answer.seq))
    again = await exchange(db, node, "跟进", "依据第一张卡得出的私有判断")
    await MessageRepository(db).update(replace(again, context=trace))
    trace, sent = await inspect(db, local(db), node, "加速度", Restrictions((answer.id,)))
    assert trace.own_messages == 0 and not trace.knowledge_ids
    assert all(value not in sent for value in ("独立原话", "私有判断", text))


async def test_real_transport_single_call_and_no_hidden_repeat(client):
    class Mock:
        def __init__(self):
            self.calls = []
        async def chat_stream(self, messages, json_output=False):
            self.calls.append(messages)
            yield "上一轮专属语句"

    fake = Mock()
    app.dependency_overrides[get_llm_client] = lambda: fake
    node = (await new_region(client))["rootNodeId"]
    api = f"/api/v1/nodes/{node}"
    await client.post(api + "/messages?stream=v2", json={"content": "先问一次", "requestId": "s1"})
    aid = (await client.get(api + "/messages")).json()[-1]["id"]
    scope = {"omitSources": [aid]}
    preview = (await client.post(api + "/context/estimate", json={"question":"再问", **scope})).json()
    assert preview["audit"]["omittedSources"] == 1 and preview["audit"]["items"] == []
    for _ in range(2):
        response = await client.post(api + "/messages?stream=v2", json={"content": "再问", "requestId": "s2", **scope})
        assert "event: done" in response.text
    assert len(fake.calls) == 2 and "上一轮专属语句" not in str(fake.calls[-1])
    trace = (await client.get(api + "/messages")).json()[-1]["context"]["audit"]
    assert trace["chatCalls"] == 1 and trace["summaryCalls"] == 0 and trace["firstTokenMs"] <= trace["elapsedMs"]



async def test_confirmed_relation_is_only_one_hop_and_removal_is_immediate(db):
    region = await create_region(db)
    node = region.root_node_id
    one = await exchange(db, node, "界面动作", "点击后直接开始。")
    two = await exchange(db, node, "可用性", "尽量减少选项。")
    three = await exchange(db, node, "改天再看", "暂不讨论。")
    repo = KnowledgeRepository(db)
    for key, answer, text in (("first", one, "重复按钮过多"), ("second", two, "降低决策成本"),
                              ("third", three, "不能越过一层联动")):
        await repo.save(KnowledgeCard(key,region.id,node,answer.id,text,text,utc_now()))
    edge = Relation("first","first",1,"second","second",1,"supports",seq=1)
    await repo.context_cards.save_edge(region.id,node,edge)
    await repo.context_cards.save_edge(region.id,node,Relation("second","second",1,"third","third",1,"supports",seq=2))
    ctx = local(db)
    trace, sent = await inspect(db, ctx, node, "重复按钮")
    assert "降低决策成本" in sent and "不能越过一层联动" not in sent
    _, exc = await inspect(db, ctx, node, "重复按钮", Restrictions((two.id,)))
    assert "降低决策成本" not in exc
    await repo.context_cards.save_edge(region.id,node,replace(edge,removed=True,seq=3))
    with pytest.raises(ConflictError):
        await ctx.recheck_scope(node,trace)
    assert "降低决策成本" not in (await inspect(db, ctx, node, "重复按钮"))[1]


async def test_dropped_request_interruption_never_restores_omitted_source(client):
    from domain.ports import LLMError
    class Offline:
        def __init__(self):
            self.calls = []
        async def chat_stream(self, messages, json_output=False):
            self.calls.append(messages)
            if len(self.calls) == 2:
                raise LLMError("llm_interrupted", "无法确认")
            if len(self.calls) == 4:
                yield "片段"
                raise LLMError("llm_interrupted", "中断")
            yield "受限资料"
    mock = Offline()
    app.dependency_overrides[get_llm_client] = lambda: mock
    node = (await new_region(client))["rootNodeId"]
    base = f"/api/v1/nodes/{node}/messages"
    await client.post(base+"?stream=v2",json={"content":"首次问题"})
    answer = (await client.get(base)).json()[-1]
    payload = {"content":"新问题","requestId":"repeat"}
    await client.post(base+"?stream=v2",json={**payload,"omitSources":[answer["id"]]})
    failed = (await client.get(base)).json()[-1]
    assert failed["role"] == "user" and failed["context"]["audit"]["status"]=="unknown"
    await client.post(base+"?stream=v2",json=payload)
    assert "受限资料" not in str(mock.calls[-1])
    assert (await client.get(base)).json()[-2]["context"].get("audit") is None
    await client.post(base+"?stream=v2",json={"content":"再次验证"})
    assert (await client.get(base)).json()[-1]["context"]["audit"]["status"]=="partial"


async def test_resume_then_continue_uses_original_task_not_intervening_messages(client):
    node = (await new_region(client))["rootNodeId"]
    api = f"/api/v1/nodes/{node}"
    for i,text in enumerate(("英语语法中的主语", "换个话题，活塞怎么运动", "回到英语语法")):
        data = await client.post(api+"/messages?stream=v2",json={"content":text,"requestId":"turn"+str(i)})
        assert "event: done" in data.text
    view = (await client.post(api+"/context/estimate",json={"question":"接着上面继续"})).json()
    assert [item["seq"] for item in view["audit"]["items"]] == [2,6]
