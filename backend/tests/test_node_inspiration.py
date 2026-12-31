"""用三组问答、一组练习核验灵感时机。模拟传输，保留正式路由、数据库与节点整理。"""
from dataclasses import asdict, replace
import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.deps import get_settings_store, get_llm_client
from domain.model_profiles import ModelProfile, ModelProfiles
from domain.model_settings import ModelSettings
from app.deps_study import get_embedded_intent
from app.main import app
from domain.inspiration import opportunity, checked
from domain.insights import assess, TurnHint
from domain.node_basis import Basis
from tests.http_helpers import new_region
from tests.test_intent import Model, ROOT
from tests.test_node_basis import LOCAL, REV, Local, plan, read, send, settled, turn
from tests.test_study_evidence import attempt

CASES = {
    "reframe": [
        ("为什么前齿轮32齿，后齿轮16齿，踩一圈后轮转两圈？", "前后齿轮的齿数之比是二比一。"),
        ("可是它们连接的是同一条链条，为什么转速不一样？", "链条走过同样距离，小齿轮转过的角度更大。"),
        ("我还是不理解，链条移动速度一样，为什么两个齿轮不是一样快？", "链条同速，齿轮的角速度却可以不同。"),
    ],
    "connect": [
        ("咖啡店的位置应该怎么选？", "选址要比较客流和租金。"),
        ("咖啡豆的采购成本应该怎么控制？", "按每杯的原料消耗计算。"),
        ("为什么有些咖啡店装修特别贵？", "装修含施工与设备费用。"),
        ("咖啡店要怎么设计会员制度？", "可比较不同会员的复购频率。"),
        ("咖啡师的工资应该怎么制定？", "工资要考虑技能与工时。"),
    ],
    "apply": [
        ("什么是二分查找？", "二分查找每次比较中间元素。"),
        ("为什么每次都能排除一半的数据？", "有序性保证另一半不可能含有目标。"),
        ("如果目标不存在，为什么最终会出现 low 大于 high？", "左右边界交错说明候选区间为空。"),
        ("如果数组里有重复元素，如何找到第一个出现的位置？", "相等时保留左侧继续寻找边界。"),
        ("所以二分查找的本质是不是不断缩小满足条件的边界？", "单调条件允许不断缩小边界范围。"),
    ],
}
IDEAS = {
    "reframe": {"title":"大小轮子", "question":"给两个齿轮各画一个点，链条走过相同距离，哪个点转的圈数多？"},
    "connect": {"title":"每天卖多少杯", "question":"把房租、工资和原料合在一起，每天要卖多少杯才保本？"},
    "apply": {"title":"第一个故障版本", "question":"若故障从某一版起一直存在，能用二分查找定位第一版吗？"},
}


def states(kind):
    basis = None
    for i, (q,a) in enumerate(CASES[kind]):
        snap = turn(i,basis,q,a)
        basis = snap.advance(plan(q, int(i>0 and kind == "reframe"), summary={"known":a}))
        yield basis


@pytest.mark.parametrize("kind", CASES)
def test_screen(kind):
    *early, basis = states(kind)
    assert not any(map(opportunity,early))
    assert opportunity(Basis.decode(asdict(basis))) == kind
    assert not opportunity(replace(basis, question="我自己先试着验证，不要提示"))
    assert not opportunity(replace(basis, question="我已经明白了"))
    assert not opportunity(turn(6,basis,"换个话题").advance(plan("换个话题",drift="闲聊")))
    assert not opportunity(turn(6,basis,"说明").advance(plan("说明",drift="偏移",cue="说明",direction="别处")))
    assert not checked({"title":"回顾", "question":basis.question},basis)
    assert not checked({"title":"认知盲区", "question":"你是不是又错了？"},basis)
    assert not checked({"title":"更多", "question":"https://example.org?"},basis)
    assert not checked({"title":basis.initial[:10],"question":"苹果和地球坠落时的速度会一样吗？"},basis)
    assert not checked(None,basis)


def test_repeat_without_progress_and_explicit_exploration():
    q = "为什么前后两个齿轮转速不同？"
    basis = None
    for i in range(3):
        basis = turn(i, basis, q, "转速取决于齿数。").advance(plan(q, int(i > 0), summary={"known":"转速取决于齿数。"}))
    assert opportunity(basis) == "reframe"
    assert not opportunity(replace(basis, question="再举个例子"))
    broad = list(states("connect"))[-1]
    assert not opportunity(replace(broad, initial="先做广泛调研"))
    one, two, three, four, five = broad.trail
    merged = replace(three,topic=one.topic,new=False)
    assert opportunity(replace(broad,trail=(one,two,merged,four,five))) == "connect"
    assert not opportunity(replace(broad,trail=(one,two,three,four,merged)))
    legacy = asdict(broad)
    del legacy["trail"]
    assert not opportunity(Basis.decode(legacy))


def test_distinct_questions_merged_by_model_keep_separate_signals_only():
    basis = None
    for i,(q,a) in enumerate(CASES["connect"]):
        basis = turn(i,basis,q,a).advance(plan(q,int(i in (1,2)),summary={"known":a}))
    assert len(basis.topics) == 3 and basis.topics[0].merges == 2
    assert opportunity(basis) == "connect"


def test_independent_wrong_answers_only():
    common = dict(concept="一般过去时的助动词", explanation="助动词已经承担过去时，实义动词要用原形。")
    one = attempt(1,True, prompt="昨天我去了学校。", options=["I went","I go"], **common)
    two = attempt(2, prompt="你昨天去学校了吗？", options=["Did you go?","Did you went?"], **common)
    three = attempt(3, prompt="她昨天没有看见我。", options=["She didn't see me.","She didn't saw me."], **common)
    assert not assess([one,two], []).prompt
    result = assess([one,two,three], [])
    assert result.state == "contrast" and result.prompt and result.support == (two,three)
    assert not assess([two,three], [TurnHint(6,"我在找反例","a","好")]).prompt
    for field in (dict(attempt=2), dict(assistance="hint"), dict(questionId="q2"), dict(choice=0)):
        other = replace(three,evidence={**three.evidence,**field})
        assert not assess([two,other], []).prompt


class Coach(Local):
    def __init__(self,kind):
        super().__init__()
        self.kind = kind
        self.guides = []

    def note(self, i):
        q,a = CASES[self.kind][i]
        return plan(q,int(i>0 and self.kind=="reframe"),summary={"known":a},drift="主线")

    async def understand(self, request, rev, memory, idle):
        body = request(1)
        if body["mode"] == "branches":
            self.guides.append(body)
            return {"state":"继续", "branches":[IDEAS[self.kind]]}
        self.calls.append(body)
        return self.note(len(self.calls)-1)


async def wait_all():
    await settled()
    if app.state.node_reviews.readers:
        await asyncio.wait_for(asyncio.gather(*app.state.node_reviews.readers), 4)


def use_chat(**tasks):
    main = ModelProfiles.single(ModelSettings("openai", "main", "http://127.0.0.1:1"))
    light = ModelProfile("lite","轻量",ModelSettings("openai","lite","http://localhost:1"))
    profiles = replace(main,profiles=(*main.profiles,light),tasks=tasks)
    app.dependency_overrides[get_settings_store] = lambda: SimpleNamespace(load_profiles=lambda:profiles)


async def suggest(client, region, msg, model, **extra):
    app.dependency_overrides[get_llm_client] = lambda:model
    payload = {"regionId":region["id"],"answer":msg["id"]+"/"+msg["revision"],"modelVersion":0,**extra}
    response = await client.post(ROOT+region["rootNodeId"]+"/inspiration/suggest",json=payload)
    assert response.is_success, response.text
    return response.json()


@pytest.mark.parametrize("kind", CASES)
async def test_live_route(client,kind):
    use_chat()
    model = Model(IDEAS[kind])
    coach = Coach(kind)
    app.dependency_overrides[get_embedded_intent] = lambda:coach
    region = await new_region(client)
    node = region["rootNodeId"]
    path = ROOT+node+"/inspiration?regionId="+region["id"]
    for i,(q,a) in enumerate(CASES[kind]):
        msg = await send(client,node,q,a,review={**LOCAL,"inspiration":True})
        await wait_all()
        if i < len(CASES[kind])-1:
            assert not (await client.get(path)).json().get("eligible") and not coach.guides
            assert not await suggest(client,region,msg,model) and not model.calls
    basis,_ = await read(node)
    assert opportunity(basis) == kind, basis
    key = msg["id"]+"/"+msg["revision"]
    assert (await client.get(path)).json()["eligible"] == key
    assert not await suggest(client,region,msg,model,modelVersion=1)
    assert not await suggest(client,region,msg,model,answer=key+"x") and not model.calls
    for _ in range(2):
        assert await suggest(client,region,msg,model) == dict(IDEAS[kind],answer=key,token=None)
    assert not coach.guides and len(coach.calls)==len(CASES[kind])
    assert len(model.calls)==1 and model.calls[0][0].startswith("INSPIRATION_JSON")
    assert IDEAS[kind]["title"] not in str(basis)
    assert all(t.id not in str(model.calls[0][1]) for t in basis.topics)
    await send(client,node,"新问题","新回答",review=None)
    assert "eligible" not in (await client.get(path)).json()
    assert not await suggest(client,region,msg,model) and len(model.calls)==1


@pytest.mark.parametrize("action", ["dismiss", "send"])
async def test_practice_read_and_dismiss(client, action):
    use_chat()
    from infra.db import get_db
    from infra.repositories.study import StudyRepository
    region = await new_region(client)
    node = region["rootNodeId"]
    msg = await send(client,node,"英语时态","先观察句子。",review=None)
    path = ROOT+node+"/inspiration"
    async def get():
        return (await client.get(path,params={"regionId":region["id"]})).json()["candidate"]
    for i,stem in enumerate(("昨天我去了学校。","你昨天去学校了吗？","她昨天没有看见我。"),1):
        row = attempt(i,i==1,prompt=stem,concept="过去时的助动词", explanation="助动词已经承担了过去时。")
        async for db in app.dependency_overrides[get_db]():
            await StudyRepository(db).record(region_id=region["id"],node_id=node,message_id=msg["id"],
                 source_revision=msg["revision"],kind=row.kind,subject_id=row.subject_id,version=i,
                 operation_id=str(uuid4()),evidence=row.evidence)
            await db.commit()
        if i < 3:
            assert not await get()
    offer = await get()
    assert offer["kind"] == "contrast" and "你昨天" in offer["prompt"] and "她昨天" in offer["prompt"]
    assert "我去了学校" not in offer["prompt"] and len(offer["evidence"]) == 2
    model=Model({"title":"谁来变形","question":"过去时的助动词和实义动词，哪一个需要变形？"})
    assert not await suggest(client,region,msg,model,token="0"*32) and not model.calls
    for _ in range(2):
        idea = await suggest(client,region,msg,model,token=offer["token"])
        assert idea["question"] == model.reply["question"] and idea["token"] == offer["token"]
    assert len(model.calls)==1 and model.calls[0][1]=={"考点":"过去时的助动词"}
    if action == "send":
        await send(client,node,idea["question"],"先找助动词。",review=None,inspirationToken=offer["token"])
        report = (await client.get(ROOT+node+"/reflection",params={"regionId":region["id"]})).json()
        assert report["observations"][0]["followUp"]["edited"] is False
    else:
        result = await client.post(path,json={"regionId":region["id"],"token":offer["token"],"action":"dismiss"})
        assert result.is_success
    assert not await get()
    assert not await suggest(client,region,msg,model,token=offer["token"])


async def test_authorized_api_cannot_supply_spark(client,monkeypatch):
    use_chat(nodeContext="lite")
    main = Model(IDEAS["reframe"])
    model = Model(None)
    monkeypatch.setattr("app.deps.client_for",lambda s:model)
    region = await new_region(client)
    node = region["rootNodeId"]
    for i,(q,a) in enumerate(CASES["reframe"]):
        model.reply = {**Coach("reframe").note(i), "spark":{"title":"轻量生成","question":"齿轮大小有什么不同？"}}
        msg=await send(client,node,q,a,review={"source":"api","inspiration":True})
        await wait_all()
        result = (await client.get(ROOT+node+"/inspiration",params={"regionId":region["id"]})).json()
        assert bool(result.get("eligible")) == (i==2), (i,result,await read(node))
    assert len(model.calls)==3 and not any("spark" in call[0] for call in model.calls)
    assert (await suggest(client,region,msg,main))["title"] == "大小轮子" and len(main.calls)==1
    assert "大小轮子" not in str(await read(node))


async def test_legacy_prediction_does_not_accept_light_api_idea(client,monkeypatch):
    use_chat(intent="lite")
    region=await new_region(client)
    node=region["rootNodeId"]
    for q,a in CASES["reframe"][:2]:
        msg=await send(client,node,q,a,review=None)
    light=Model({"completion":"换个条件会怎样？","capsule":IDEAS["reframe"]})
    monkeypatch.setattr("app.deps.client_for",lambda settings:light)
    payload={"regionId":region["id"],"messageId":msg["id"],"revision":msg["revision"],"mode":"chat",
             "requestId":str(uuid4()),"automatic":True,"modelVersion":0,"capsule":True}
    response=await client.post(ROOT+node+"/intent",json=payload)
    assert response.is_success, response.text
    assert response.json()["completion"]==light.reply["completion"] and not response.json()["capsule"]
    assert "capsule" not in light.calls[0][0]


async def test_main_result_discarded_when_permission_changes(client):
    use_chat()
    coach = Coach("reframe")
    app.dependency_overrides[get_embedded_intent] = lambda:coach
    region=await new_region(client)
    node=region["rootNodeId"]
    for q,a in CASES["reframe"]:
        msg=await send(client,node,q,a,review={**LOCAL,"inspiration":True})
        await wait_all()
    started, resume = asyncio.Event(), asyncio.Event()
    class Slow(Model):
        async def chat_stream(self, messages, json_output=False):
            started.set()
            await resume.wait()
            async for chunk in super().chat_stream(messages, json_output):
                yield chunk
    main = Slow(IDEAS["reframe"])
    running=asyncio.create_task(suggest(client,region,msg,main))
    try:
        await asyncio.wait_for(started.wait(), 3)
        assert not await suggest(client,region,msg,main)
        changed=await client.put(ROOT+node+"/inspiration",json={"regionId":region["id"],"enabled":False})
        assert changed.is_success
    finally:
        resume.set()
    assert not await running and len(main.calls)==1 and not coach.guides


@pytest.mark.parametrize("stop", ["off","region","refuse","failure","unavailable"])
async def test_silence_keeps_basis(client,stop):
    if stop != "unavailable":
        use_chat()
    main = Model({"skip":True} if stop=="refuse" else "invalid")
    coach = Coach("reframe")
    app.dependency_overrides[get_embedded_intent] = lambda:coach
    region=await new_region(client)
    node=region["rootNodeId"]
    path=ROOT+node+"/inspiration"
    if stop=="region":
        assert (await client.put(path,json={"regionId":region["id"],"enabled":False})).is_success
    for q,a in CASES["reframe"]:
        msg=await send(client,node,q,a,review={**LOCAL,"inspiration":stop!="off"})
        await wait_all()
    for _ in range(2):
        assert not await suggest(client,region,msg,main)
    assert (await read(node))[0].drift.rounds==3
    assert not coach.guides and len(main.calls)==int(stop in ("refuse","failure"))


async def test_joint_prediction_retains_automatic_branches(client):
    use_chat()
    class Joint(Coach):
        async def predict(self,prompt,*args):
            assert prompt.request()["withDirections"]
            return {"completion":"换个条件会怎样？","branches":[{"title":"一个新方向","question":"该如何验证？"}],
                    "note":self.note(2)},False
    coach=Joint("reframe")
    app.dependency_overrides[get_embedded_intent]=lambda:coach
    region=await new_region(client)
    node=region["rootNodeId"]
    for q,a in CASES["reframe"][:2]:
        await send(client,node,q,a,review={**LOCAL,"inspiration":True})
        await wait_all()
    msg=await send(client,node,*CASES["reframe"][-1],review={**LOCAL,"inspiration":True,"joinPrediction":True})
    payload={"regionId":region["id"],"messageId":msg["id"],"revision":msg["revision"],"mode":"chat",
             "requestId":str(uuid4()),"automatic":True,"modelVersion":0,"window":4096,"withDirections":True,
             "localRevision":REV,"memoryGb":3,"idleSeconds":60,"capsule":True}
    result=await client.post(ROOT+node+"/intent",json=payload)
    assert result.is_success and result.json()["branches"][0]["title"]=="一个新方向", result.text
    await wait_all()
    assert not result.json().get("capsule")
    assert (await suggest(client,region,msg,Model(IDEAS["reframe"])))["title"]=="大小轮子"
    assert not coach.guides and len(coach.calls)==2
