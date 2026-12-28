"""知识单元之间的证据隔离与修订，不使用真实资料或模型。"""
import json
from uuid import uuid4

import pytest
from sqlalchemy import delete, func, select, update

from domain.analysis import KnowledgeCard
from domain.cards import excerpts, normalize
from domain.datetime_utils import utc_now
from domain.evidence import content_revision
from domain.figure_specs import normalize as figure_spec
from domain.figures import Anchor, Figure
from domain.message import Message
from domain.mkl import SourceVersion, from_card
from domain.node import Node
from domain.practice import Practice, build_deck
from domain.practice_case import Task, link_cases
from domain.practice_queue import Move
from domain.region import Region
from infra.db import DBKnowledgeCard, DBMessage
from infra.mkl_schema import DBCaseSource, DBUnitRelation, DBUnitSource, DBUnitReceipt
from infra.mkl_upgrade import ensure_mkl
from infra.repositories import KnowledgeRepository, MessageRepository, NodeRepository, RegionRepository
from infra.repositories.cards import CardRepository
from infra.repositories.figures import FigureRepository
from infra.repositories.practice import PracticeRepository
from infra.repositories.practice_cases import CaseRepository
from infra.repositories.study import StudyRepository
from infra.repositories.work import WorkRepository
from infra.schema import DBMaintenance, DBPracticeCase
from infra.study_upgrade import ensure_study
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.answer_practice import AnswerPractice
from services.card_editor import CardEditor
from services.errors import ConflictError, InvalidReferenceError
from services.knowledge_units import KnowledgeUnits
from services.learning import Learning
from tests.conftest import history_for

RULE = "要判断数量变化，先确定初始量，再跟踪每次增加的份数。"
SOURCE = RULE + "例如，初始有三份，随后再多两份，共有五份。"


async def _setup(db):
    assert db.bind.url.database == ":memory:"
    conn = await db.connection()
    await conn.run_sync(ensure_study)
    await conn.run_sync(ensure_mkl)
    await RegionRepository(db).save(Region("r","数量变化",None,"n",utc_now()))
    await NodeRepository(db).save(Node.create_root("n","r"))
    await MessageRepository(db).save(Message("m","n","assistant",SOURCE,utc_now()))
    editor = CardEditor(NodeRepository(db),MessageRepository(db),KnowledgeRepository(db),CardRepository(db),
                       StudyRepository(db),history_for(db),SQLAlchemyUnitOfWork(db))
    await db.commit()
    return editor, KnowledgeUnits(editor)


async def _card(editor, key, text, node="n", message="m"):
    card = KnowledgeCard(key,"r",node,message,text,normalize(text),utc_now())
    await editor.history.record("r","knowledge",node,cards=[key])
    await editor.knowledge.save(card)
    await editor.uow.commit()
    return card


def _walk(n):
    return {
        "given":f"有{n}份，再加两份", "aim":"求变化后的总量", "review":"已核对增加的方向和计量单位",
        "steps":[
            {"node":0, "clue":f"{n}份", "why":"这表示原有的份数", "result":f"初始量为{n}",
             "reject":[{"label":"从零开始","reason":"忽略原有份数会低估结果"}]},
            {"node":1, "clue":"再加两份", "why":"新增两份需要加在初始量上", "result":str(n+2),
             "reject":[{"label":"减去两份","reason":"题目说增加而非取走"}]},
        ]
    }


async def _material(db,editor):
    figure = Figure("f","n",1,1,figure_spec({"kind":"flow","nodes":["找初始量","合并增量"],
                    "edges":[[0,1]],"walk":_walk(3)},stored=True),{},(Anchor("m",16,1),))
    await FigureRepository(db).insert(figure)
    raw = {"title":"变化题","items":[
        {"topic":"判断增量","mode":"变式","basis":RULE,"clue":"再加两份","prompt":_walk(i)["given"],
         "answer":{"text":str(i+2),"why":"增加了两份"},
         "others":[{"text":str(i),"why":"遗漏增加的两份"},{"text":str(i+1),"why":"只算了一份"}]}
        for i in range(5)]}
    title,items = build_deck(raw,(),"p",answer_source=SOURCE)
    row = Practice("p","n","m",content_revision(SOURCE),1,title,1,items,[[]],0,[list(range(5))])
    store = PracticeRepository(db)
    await store.insert(row)
    cases = CaseRepository(db)
    links = link_cases({0:figure}, [Task(row,i) for i in range(5)],
                       [{"q":i+1,"view":0,"answer":str(i+2),"trace":_walk(i)["steps"]} for i in range(5)])
    assert len(links)==5
    await cases.attach(links)
    await db.commit()
    service = AnswerPractice(store,editor.nodes,editor.messages,None,editor.uow,set(),
                Learning(FigureRepository(db),store,cases),editor.events)
    return figure,row,links,service


async def _answer(service,row,link,step,correct=True,hint=False):
    item = row.items[row.order[row.cursor]]
    if hint:
        row = await service.save("n","r","p",Move("hint",row.revision,str(uuid4()),item["id"]))
    choice = (item["correct"]+int(not correct))%3
    action = Move("pick",row.revision,str(uuid4()),item["id"],item["options"][choice]["id"],link.id,step)
    result = await service.save("n","r","p",action)
    assert await service.save("n","r","p",action) == result
    return result


async def test_two_cases_share_one_rule_without_conflating_progress(db):
    editor, units = await _setup(db)
    await _card(editor,"rule",RULE)
    figure,row,links,service = await _material(db,editor)
    original = (await units.read("n","r"))["units"][0]
    assert original["evidenceSeqs"] == [] and not original["links"]
    row = await _answer(service,row,links[0],0,hint=True)
    second = links[row.order[row.cursor]]
    row = await _answer(service,row,second,1)
    attempts = await editor.events.recent("r",kinds=("practice.answered",))
    assert [f.evidence["assistance"] for f in attempts]==["none","hint"]
    result = (await units.read("n","r"))["units"][0]
    assert set(result["evidenceSeqs"]) == {f.seq for f in attempts}
    assert {ref["caseId"] for ref in result["links"]} == {links[0].id,second.id}
    assert {tuple(ref["targets"]) for ref in result["links"]} == {("node/0",),("node/1",)}
    assert all(ref["evidenceSeq"] in result["evidenceSeqs"] for ref in result["links"])
    revised = {**figure.spec,"nodes":["找初始量","核对单位后再合并"]}
    updated,changed = figure.edit("repair",{},figure.archive("initial"),replacement=revised)
    await FigureRepository(db).update(updated,changed,previous_spec=figure.spec)
    await db.commit()
    archived = (await units.read("n","r"))["units"][0]
    assert {v["status"] for v in archived["links"]}=={"archived"}
    assert {v["figureVersion"] for v in archived["links"]}=={1}
    assert await service.paths("n","r","p") == []
    await db.execute(update(DBCaseSource).where(DBCaseSource.case_id==links[0].id).values(mel=999))
    await db.commit()
    fallback = (await units.read("n","r"))["units"][0]
    assert {v["status"] for v in fallback["links"]}=={"archived","missing"}
    assert fallback["claim"]==RULE
    await db.execute(update(DBPracticeCase).where(DBPracticeCase.id==second.id).values(walk="{}"))
    await db.commit()
    assert {v["status"] for v in (await units.read("n","r"))["units"][0]["links"]}=={"missing"}


async def _offer(db,editor):
    change = WorkRepository(db)
    await editor.events.enqueue("n","m",content_revision(SOURCE))
    await editor.events.enqueue("n","m",content_revision(SOURCE))
    await db.commit()
    task = await change.claim()
    assert task
    source,cards = await change.material(task)
    await db.commit()
    return task, excerpts(source,"m",content_revision(SOURCE),cards), [(c.id,c.version) for c in cards]


async def test_duplicate_increments_lock_and_acceptance_are_guarded(db):
    editor, units = await _setup(db)
    await editor.events.enqueue("n","m",content_revision(SOURCE))
    assert await db.scalar(select(func.count()).select_from(DBMaintenance)) == 0
    await editor.events.preferences("r","",None,True)
    task,candidates,before = await _offer(db,editor)
    assert candidates
    await WorkRepository(db).finish(task,candidates,before)
    await db.commit()
    rows = await editor.pending("n")
    assert rows and await editor.knowledge.list_by_region("r")==[]
    await editor.decide("n",rows[0].id,True)
    assert len((await units.read("n","r"))["units"])==1
    target = (await editor.knowledge.list_by_region("r"))[0]
    await editor.events.enqueue("n","m",content_revision(SOURCE))
    assert not await WorkRepository(db).claim()
    update_text = "只有满足额外条件时，要判断数量变化，先确定初始量，再跟踪每次增加的份数。"
    await editor.messages.save(Message("delta","n","assistant",update_text,utc_now()))
    await editor.events.enqueue("n","delta",content_revision(update_text))
    worker = WorkRepository(db)
    task = await worker.claim()
    source,cards = await worker.material(task)
    candidates = excerpts(source,task.message_id,task.revision,cards)
    before = [(c.id,c.version) for c in cards]
    assert len(candidates)==1 and candidates[0].target_id==target.id
    await editor.revise("n",target.id,1,None,True,None)
    await WorkRepository(db).finish(task,candidates,before)
    assert not await editor.pending("n")
    assert (await db.get(DBUnitReceipt,("delta",content_revision(update_text)))).outcome=="stale"
    await db.commit()
    with pytest.raises(ConflictError):
        await editor.revise("n",target.id,2,"手改",None,None)
    await db.rollback()
    assert (await units.read("n","r"))["units"][0]["locked"]


async def test_related_accounts_are_branch_scoped_and_reversible(db):
    editor, units = await _setup(db)
    await _card(editor,"rule",RULE)
    for key in ("a","b"):
        await editor.history.record("r","branch",key,parent="n")
        await editor.nodes.save(Node(key,"r","n",key,1,utc_now(),fork_message_id="m"))
        await editor.messages.save(Message("m"+key,key,"assistant","只有来源 "+key+" 才有这条补充。",utc_now()))
        await db.commit()
    await _card(editor,"part","只有来源 a 才有这条补充。","a","ma")
    await units.connect("a","r","part",1,"rule",1,"example")
    branch = (await units.read("a","r"))["units"]
    assert any("只有来源 a" in " ".join(v["examples"]) for v in branch if v["id"]=="rule")
    assert "只有来源 a" not in json.dumps(await units.read("b","r"),ensure_ascii=False)
    assert "只有来源 a" not in json.dumps(await units.read("n","r"),ensure_ascii=False)
    with pytest.raises(ConflictError):
        await units.connect("b","r","rule",1,"part",1,"shared")
    await db.rollback()
    await units.connect("a","r","part",1,"rule",1,"example",True)
    assert not any(v["relations"] for v in (await units.read("a","r"))["units"])
    await editor.knowledge.delete("part")
    await db.commit()
    assert await db.scalar(select(func.count()).select_from(DBUnitRelation))==0
    assert (await units.read("a","r"))["units"][0]["claim"]==RULE


async def test_old_body_is_read_only_and_structured_card_requires_explicit_labels(db):
    editor, units = await _setup(db)
    db.add(DBKnowledgeCard(id="old",region_id="r",node_id="n",source_message_id="m",content=RULE,
                          normalized_content=normalize(RULE),created_at=utc_now()))
    await db.commit()
    assert (await units.read("n","r"))["units"][0]["origin"]=="原有卡片"
    assert await db.scalar(select(func.count()).select_from(DBUnitSource))==0
    content = "规则一：每次增加一份。\n规则二：每次取走一份。"
    card = await _card(editor,"multi",content)
    data = from_card(card,await editor.messages.get_by_id("m"),SourceVersion("edit",1,1))
    assert len(data)==2 and len({u.id for u in data})==2
    await db.execute(update(DBUnitSource).where(DBUnitSource.card_id=="multi").values(language=999))
    rows = [v for v in (await units.read("n","r"))["units"] if v["cardIds"][0]=="multi"]
    assert len(rows)==1 and rows[0]["kind"]=="原文"


async def test_explicit_sharing_and_prerequisites_do_not_change_originality(db):
    editor, units = await _setup(db)
    await _card(editor,"c1",RULE)
    await _card(editor,"c2","判断数量先核对单位。")
    await units.connect("n","r","c1",1,"c2",1,"shared")
    await units.connect("n","r","c1",1,"c2",1,"shared")
    assert all(set(v["cardIds"])=={"c1","c2"} for v in (await units.read("n","r"))["units"])
    await units.connect("n","r","c1",1,"c2",1,"depends")
    with pytest.raises(InvalidReferenceError):
        await units.connect("n","r","c2",1,"c1",1,"depends")
    await db.rollback()
    await editor.revise("n","c1",1,"修订为先确认时间。",None,None)
    assert not any(v["relations"] for v in (await units.read("n","r"))["units"])
    await editor.revise("n","c1",2,None,None,1)
    assert any(v["relations"] for v in (await units.read("n","r"))["units"])



async def test_3d_keeps_case_baseline_manual_change_and_local_reading_separate(db):
    editor, units = await _setup(db)
    await _card(editor,"rule",RULE)
    _,row,links,practice = await _material(db,editor)
    raw = {"kind":"scene", "title":"位移", "guide":"观察位置变化", "duration":4,
           "controls":[{"key":"speed","label":"速度","min":1,"max":4,"initial":1}],
           "objects":[{"id":"marker","name":"位置标记","type":"sphere","pos":["speed*t",0,0]}],
           "readings":[{"label":"位移","value":"speed*t","unit":"米"}]}
    walk = _walk(0)
    walk["baseline"] = {"speed":1}
    walk["steps"].append({"clue":"2","why":"移动的终点在正轴方向","result":"2",
                          "reject":[{"label":"相反方向","reason":"给的是正方向速度"}]})
    for i,step in enumerate(walk["steps"]):
        step.pop("node",None)
        step.update(at=i,focus=["marker"],title="位置变化")
    scene = Figure("scene","n",1,1,figure_spec({**raw,"walk":walk},stored=True),{},(Anchor("m",17,1),))
    await FigureRepository(db).insert(scene)
    case, = link_cases({0:scene},[Task(row,0)],[{"q":1,"view":0,"answer":"2","trace":walk["steps"]}])
    await CaseRepository(db).attach([case])
    await db.commit()
    await _answer(practice,row,case,1)
    practice.learning = Learning(FigureRepository(db),PracticeRepository(db),CaseRepository(db),editor.events,editor.nodes)
    state = {"params":{"speed":1},"time":1}
    assert await practice.position("n","r","p",case.id,1,state)==2
    assert not await editor.events.recent("r",kinds=("figure.experiment",))
    state = {"params":{"speed":3},"time":2}
    assert await practice.position("n","r","p",case.id,2,state)==3
    assert await practice.position("n","r","p",case.id,2,state)==3
    experiment, = await editor.events.recent("r",kinds=("figure.experiment",))
    data = (await units.read("n","r"))["units"][0]
    model, = [r for r in data["links"] if r.get("figureId")=="scene"]
    assert model["targets"]==["object/marker"] and model["baseline"]=={"speed":1}
    assert model["params"]=={"speed":3} and model["outputs"][0]["value"]==6
    assert model["evidenceSeq"]==experiment.seq
    assert (await FigureRepository(db).get("n","scene")).state=={}


async def test_delta_approval_records_a_new_claim_and_retractable_boundary(db):
    editor, units = await _setup(db)
    await _card(editor,"rule",RULE)
    await editor.events.preferences("r","",None,True)
    new = "只有满足额外条件时，要判断数量变化，先确定初始量，再跟踪每次增加的份数。"
    await editor.messages.save(Message("next","n","assistant",new,utc_now()))
    await editor.events.enqueue("n","next",content_revision(new))
    await db.commit()
    worker = WorkRepository(db)
    task = await worker.claim()
    source,cards = await worker.material(task)
    rows = excerpts(source,task.message_id,task.revision,cards)
    assert rows and rows[0].operation=="ADD_BOUNDARY"
    await worker.finish(task,rows,[(c.id,c.version) for c in cards])
    await db.commit()
    pending, = await editor.pending("n")
    await editor.decide("n",pending.id,True)
    assert not await editor.pending("n")
    page = (await units.read("n","r"))["units"]
    parent, = [v for v in page if v["id"]=="rule"]
    entry, = [v for v in page if v["id"]!="rule"]
    assert parent["claim"]==RULE and parent["version"]==1 and new in parent["boundaries"]
    assert entry["origin"]=="采纳原句" and entry["relations"][0]["type"]=="boundary"
    await units.connect("n","r",entry["id"],1,"rule",1,"boundary",True)
    parent, = [v for v in (await units.read("n","r"))["units"] if v["id"]=="rule"]
    assert new not in parent["boundaries"]
    with pytest.raises(ConflictError):
        await editor.decide("n",pending.id,True)


async def test_no_change_delivery_is_quiet_across_worker_restarts_and_policy_changes(db):
    editor, units = await _setup(db)
    await editor.events.preferences("r","",None,True)
    text = "你好。"
    revision = content_revision(text)
    await editor.messages.save(Message("quiet","n","assistant",text,utc_now()))
    await editor.events.enqueue("n","quiet",revision)
    assert (await units.read("n","r"))["maintenancePending"]
    worker = WorkRepository(db)
    task = await worker.claim()
    await worker.finish(task,[],[])
    await db.commit()
    assert (await db.get(DBUnitReceipt,("quiet",revision))).outcome=="unchanged"
    await editor.events.preferences("r","",None,False)
    await editor.events.preferences("r","",None,True)
    await editor.events.enqueue("n","quiet",revision)
    assert not await WorkRepository(db).claim()
    assert not (await units.read("n","r"))["maintenancePending"]
    await db.execute(delete(DBMessage).where(DBMessage.id=="quiet"))
    assert await db.scalar(select(func.count()).select_from(DBUnitReceipt))==0


async def test_revoked_source_and_disputed_attempt_hide_personal_links(db):
    editor, units = await _setup(db)
    await _card(editor,"author",RULE)
    _,row,links,practice = await _material(db,editor)
    row = await _answer(practice,row,links[0],0,correct=False)
    assert (await units.read("n","r"))["units"][0]["links"]
    dispute = Move("dispute",row.revision,str(uuid4()),row.items[0]["id"])
    await practice.save("n","r","p",dispute)
    data = (await units.read("n","r"))["units"][0]
    assert not data["links"] and not data["evidenceSeqs"]
    await db.execute(delete(DBMessage).where(DBMessage.id=="m"))
    await db.commit()
    assert not (await units.read("n","r"))["units"]
    assert await db.scalar(select(func.count()).select_from(DBUnitSource))==0
    assert await db.scalar(select(func.count()).select_from(DBCaseSource))==0
