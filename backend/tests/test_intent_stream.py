"""针对增量协议、统一请求、权限和跨端重试的离线验收。"""
import asyncio
import codecs
import json
from uuid import uuid4

import pytest

from domain.intent import Plan, combined
from services.intent_stream import IntentStream
from services.local_prompt import LocalPrompt, Material
from tests.test_intent import Model, ROOT, start, use_model, QUESTION, ANSWER, COMPLETION


def test_chunk_utf8_json_surrogates_only_displays_closed_titles():
    frames = []
    emit = IntentStream(frames.append, mode="branch", directions=True)
    decoder = codecs.getincrementaldecoder("utf-8")()
    source = (r'{"internal":"不该展示","completion":"中文\"转义\"和\u706f\ud83d\udca1？",'
              r'"branches":[{"title":"分区一","question":"观察哪一面？"},{"title":"分区二","question":"哪边暗？"}]}')
    for n in source.encode():
        emit(decoder.decode(bytes([n])))
    shown = json.dumps(frames,ensure_ascii=False)
    assert "不该展示" not in shown
    assert all(item["title"] in {"分区一","分区二"} for frame in frames for item in frame.get("branches", []))
    assert frames[0]["completion"] == "中" and not frames[0]["complete"]
    assert frames[-1]["completion"] == '中文"转义"和灯💡？'
    assert any(len(item.get("branches", [])) == 1 and not item["branches"][0]["complete"] for item in frames)
    assert frames[-1]["branches"][1] == dict(index=1,title="分区二",question="哪边暗？",complete=True)
    with_thinking = []
    IntentStream(with_thinking.append,mode='chat')('<think>{"completion":"不展示"}</think>')
    assert not with_thinking


def test_distinct_outputs_and_missing_directions():
    plan = Plan(with_first=True,with_directions=True,limit=2)
    rows = [dict(title=t,question=q) for t,q in [
        ("已建","另一个？"), ("重复",QUESTION), ("重复三",COMPLETION), ("分支","具体一点？"), ("方向","如何选择？"),
        ("边界","能应用到哪些地方？"), ("不应出现","超出预算？")]]
    result = combined("chat",dict(completion=COMPLETION,first="具体一点？",branches=rows),plan,
                      asked=(QUESTION,),children=("已建",))
    assert result.completion == COMPLETION and result.first == "具体一点？"
    assert [item.title for item in result.branches] == ["方向","边界"]
    assert combined("branch",dict(completion=COMPLETION),Plan(with_directions=True)).missing == ("branches",)


async def test_one_stream_and_read_only_receipt(client):
    class Chunks(Model):
        async def chat_stream(self, messages, json_output=False):
            self.calls.append(messages)
            for piece in ['{"completion":"先', '看哪一步？","first":"怎么验证？","branches":[{"title":"方向",',
                          '"question":"先改变距离吗？"},', '{"title":"对比","question":"如何对照？"}]}']:
                yield piece
                await asyncio.sleep(.005)
    node,body = await start(client)
    model = Chunks("")
    use_model(model)
    post = dict(json={**body,"withFirst":True,"withDirections":True,"limit":2,"automatic":True},
                headers={"Accept":"text/event-stream"})
    response = await client.post(ROOT+node+"/intent",**post)
    assert response.status_code == 200
    frames = response.text.splitlines()
    assert 'event: preview' in frames and 'event: suggestions' in frames
    values = [json.loads(line[6:]) for line in frames if line.startswith("data: ")]
    assert values[0]["completion"] == "先"
    assert len(values[-1]["branches"]) == 2 and values[-1]["first"] == "怎么验证？"
    assert values[1]["branches"][0]["title"] == "方向" and not values[1]["branches"][0]["complete"]
    again = await client.post(ROOT+node+"/intent",**post)
    assert 'event: suggestions' in again.text and 'event: preview' not in again.text
    assert len(model.calls) == 1 and model.calls[0][0]["content"].startswith('INTENT_COMBINED_JSON')


@pytest.mark.parametrize("limit", [2, 4, 8, None])
@pytest.mark.parametrize("together", [False, True])
async def test_direction_limit_in_prompt_stream_result_and_receipt(client, limit, together):
    node, body = await start(client)
    body.update(mode="branch" if together else "branches", withDirections=together, limit=limit)
    rows = [{"title": f"方向{i}", "question": f"第{i}种情况如何区分？"} for i in range(27 if limit is None else 11)]
    reply = {"branches": [rows[0], *rows], "completion": COMPLETION}
    model = Model(reply)
    use_model(model)
    for _ in range(2):
        result = await client.post(ROOT + node + "/intent", json=body)
        assert result.status_code == 200, result.text
        assert result.json()["branches"] == rows[:limit]
    changed = await client.post(ROOT + node + "/intent", json={**body, "limit": 4 if limit != 4 else None})
    assert changed.status_code == 409 and len(model.calls) == 1
    wording = "节点数量不限" if limit is None else f"生成至多 {limit} 个节点"
    assert wording in model.calls[0][0]
    frames = []
    stream = IntentStream(frames.append, mode=body["mode"], directions=together, limit=limit)
    wire = json.dumps(reply, ensure_ascii=False)
    for offset in range(0, len(wire), 41):
        stream(wire[offset:offset+41])
    assert [r["title"] for r in frames[-1]["branches"]] == [r["title"] for r in rows[:limit]]
    assert all(len(frame.get("branches", [])) <= len(rows[:limit]) for frame in frames)
    material = Material(QUESTION, ANSWER, "id", "rev", None, ())
    for basis in [None, {"练习反馈": [{"观察": "不同题独立答对"}]}]:
        plan = Plan(limit=limit, with_directions=together)
        req = LocalPrompt(body["mode"], material, None, False, plan, basis=basis).request()
        assert req["limit"] == limit and wording in req["system"] and "None" not in req["system"]


@pytest.mark.parametrize("patch",[dict(limit=5),dict(limit=True),dict(limit=0),dict(limit="8"),dict(limit=9),
                                   dict(window=262144),dict(memoryGb=6),dict(idleSeconds=25),
                                   dict(mode="branch",withFirst=True),dict(mode="branches",withDirections=True)])
async def test_invalid_settings_no_model_call(client,patch):
    node,body = await start(client)
    model = Model({})
    use_model(model)
    result = await client.post(ROOT+node+"/intent",json={**body,**patch})
    assert 400 <= result.status_code < 500 and not model.calls


async def test_name_and_opening_never_read_sibling_text(client):
    node,body = await start(client)
    region = body['regionId']
    info = next(n for n in (await client.get('/api/v1/regions/'+region+'/nodes')).json() if n['id'] == node)
    model = Model({"completion":"新起点"})
    use_model(model)
    req = dict(regionId=region,modelVersion=0,purpose="name",title=info["title"],requestId=str(uuid4()))
    name = await client.post(ROOT+node+"/intent/idea",json=req)
    assert name.status_code==200 and name.json()['completion']=="新起点"
    assert model.calls[0][1]["history"]==[] and QUESTION not in str(model.calls) and ANSWER not in str(model.calls)
    for delta in (dict(purpose="opening"),dict(title='未提交的文字'),dict(regionId="other")):
        refused=await client.post(ROOT+node+"/intent/idea",json={**req,**delta,"requestId":str(uuid4())})
        assert refused.status_code==409
    assert len(model.calls)==1


def test_context_current_first_long_input_then_proportional_trim():
    body = "完整的小节。" * 5500
    m = Material(QUESTION,body,"id","rev",None,(("旧","仅授权轮次"),))
    prompt = LocalPrompt("chat",m,None,False,Plan(window=131072))
    full = json.loads(prompt.request()["user"])
    short = json.loads(prompt.request(.4)["user"])
    assert body in full.values() and "前文" not in short and "完整的小节" in str(short)
    selected = LocalPrompt("branch",m,body[2:7],False).request()
    assert len(selected["user"]) < 1000 and body[2:7] in selected["user"]


@pytest.mark.parametrize("question, example", [
    ("为什么压力不变？", "如何验证…？"),
    ("如何判断压力是否变化？", "为什么…？"),
    ("Why is the reading stable?", "How can I check …?"),
    ("How does the gauge work?", "Why does …?"),
])
def test_local_next_question_changes_angle_without_copying_the_original(question, example):
    material = Material(question, ANSWER, "id", "rev", None, ())
    req = LocalPrompt("chat", material, None, False).request()
    assert example in req["system"] and question not in req["system"]
    assert json.loads(req["user"])["我刚才问"] == question


def test_next_question_hides_echo_until_it_diverges_and_keeps_valid_final():
    asked = ("为什么压力不变？", "如何判断开挖面是否稳定？")
    for text in ("为什么压力不变?", "如何 判断 开挖面是否稳定？"):
        frames = []
        stream = IntentStream(frames.append, mode="chat")
        stream.exclude(asked, ())
        for char in json.dumps({"completion": text}, ensure_ascii=False):
            stream(char)
        assert frames == []
        assert combined("chat", {"completion": text}, Plan(), asked=asked).completion is None

    frames = []
    stream = IntentStream(frames.append, mode="chat")
    stream.exclude(asked, ())
    stream('{"completion":"如何判断开挖面')
    assert not frames
    stream("局部")
    assert frames[-1] == {"completion": "如何判断开挖面局部", "complete": False}
    stream('失稳？"}')
    assert frames[-1] == {"completion": "如何判断开挖面局部失稳？", "complete": True}
    # 与旧问开头相同但更短的完整问句仍然有效。
    stream = IntentStream(frames.append, mode="chat")
    stream.exclude(asked, ())
    stream('{"completion":"如何判断？"}')
    assert frames[-1] == {"completion": "如何判断？", "complete": True}


def test_previews_ignore_repeated_current_question_and_existing_titles():
    frames = []
    emit = IntentStream(frames.append,mode="chat",first=True,directions=True)
    emit.exclude(("已经问过？",),("方向Ａ",))
    emit('{"completion":"已经问过?","first":"有什么区别？另外呢？","branches":[')
    emit('{"title":"方向A","question":"不会重复显示？"},{"title":"比较","question":"有什么区别？"},')
    emit('{"title":"区别","question":"如何判断？"},{"title":"区别","question":"换个例子？"}]}')
    assert frames[-1] == {
        "first":"有什么区别？", "firstComplete":True,
        "branches":[{"title":"区别","question":"如何判断？","index":2,"complete":True}]}
    assert "方向A" not in json.dumps(frames,ensure_ascii=False)


async def test_queue_cancellation_and_manual_work_overtakes_background(tmp_path):
    from infra.intent_weights import IntentWeights
    from infra.metal_intent import MetalIntent
    core = MetalIntent(tmp_path / "unused", IntentWeights(tmp_path))
    arrived = []

    async def run(name, priority):
        async with core._turn(priority):
            arrived.append(name)
            await asyncio.sleep(0)

    async with core._turn(2):
        tasks = [asyncio.create_task(run(label, order)) for label, order in [
            ("background",2),("removed",0),("next",1),("manual",0),("manual2",0)]]
        await asyncio.sleep(0)
        tasks[1].cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    assert arrived == ["manual","manual2","next","background"] and not core.queue


async def test_memory_pressure_exit_disposes_worker_and_blocks_reload(tmp_path):
    import sys
    import time
    from domain.local_intent import LocalFailure
    from infra.intent_weights import IntentWeights
    from infra.metal_intent import MetalIntent

    core = MetalIntent(tmp_path / "unused", IntentWeights(tmp_path))
    core.process = await asyncio.create_subprocess_exec(sys.executable, "-c", "raise SystemExit(75)",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
    with pytest.raises(LocalFailure, match="内存"):
        await core._read()
    await core._stop()
    assert core.stage() == "idle" and core.process is None
    assert core.blocked_until > time.monotonic()
    with pytest.raises(LocalFailure, match="内存"):
        await core.predict("Q4_K_M",lambda scale:{},lambda:None)
