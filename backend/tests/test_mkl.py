"""知识单元之间的证据隔离与修订，不使用真实资料或模型。"""
from uuid import uuid4

from sqlalchemy import delete, func, select, update

from domain.datetime_utils import utc_now
from domain.evidence import content_revision
from domain.figure_specs import normalize as figure_spec
from domain.figures import Anchor, Figure
from domain.message import Message
from domain.node import Node
from domain.practice import Practice, build_deck
from domain.practice_case import Task, link_cases
from domain.practice_queue import Move
from domain.region import Region
from infra.db import DBMessage
from infra.mkl_schema import DBCaseSource
from infra.mkl_upgrade import ensure_mkl
from infra.repositories.mkl_material import MaterialReader
from infra.repositories import MessageRepository, NodeRepository, RegionRepository
from infra.repositories.figures import FigureRepository
from infra.repositories.practice import PracticeRepository
from infra.repositories.practice_cases import CaseRepository
from infra.repositories.study import StudyRepository
from infra.schema import DBPracticeCase
from infra.study_upgrade import ensure_study
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.answer_practice import AnswerPractice
from services.knowledge_units import KnowledgeUnits
from services.learning import Learning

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
    await db.commit()
    return KnowledgeUnits(NodeRepository(db), MessageRepository(db), StudyRepository(db), MaterialReader(db))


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


async def _material(db,units):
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
    service = AnswerPractice(store,units.nodes,units.messages,None,SQLAlchemyUnitOfWork(db),set(),
                Learning(FigureRepository(db),store,cases),units.events)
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
    units = await _setup(db)
    figure,row,links,service = await _material(db,units)
    assert not (await units.read("n", "r"))["units"]
    row = await _answer(service,row,links[0],0,hint=True)
    second = links[row.order[row.cursor]]
    row = await _answer(service,row,second,1)
    attempts = await units.events.recent("r",kinds=("practice.answered",))
    assert [f.evidence["assistance"] for f in attempts]==["none","hint"]
    result = (await units.read("n","r"))["units"][0]
    assert not {"cardIds", "relations", "locked"}.intersection(result)
    assert set(result["evidenceSeqs"]) == {f.seq for f in attempts}
    assert {ref["caseId"] for ref in result["links"]} == {links[0].id,second.id}
    assert {tuple(ref["targets"]) for ref in result["links"]} == {("node/0",),("node/1",)}
    assert all(ref["evidenceSeq"] in result["evidenceSeqs"] for ref in result["links"])
    revised = {**figure.spec,"nodes":["找初始量","核对单位后再合并"]}
    updated = figure.edit("repair",{},replacement=revised)
    await FigureRepository(db).update(updated,"repair")
    await db.commit()
    archived = (await units.read("n","r"))["units"][0]
    assert {v["status"] for v in archived["links"]}=={"missing"}
    assert archived["claim"]==RULE
    assert await service.paths("n","r","p") == []
    await db.execute(update(DBCaseSource).where(DBCaseSource.case_id==links[0].id).values(mel=999))
    await db.commit()
    fallback = (await units.read("n","r"))["units"][0]
    assert {v["status"] for v in fallback["links"]}=={"missing"}
    assert fallback["claim"]==RULE
    await db.execute(update(DBPracticeCase).where(DBPracticeCase.id==second.id).values(walk="{}"))
    await db.commit()
    assert {v["status"] for v in (await units.read("n","r"))["units"][0]["links"]}=={"missing"}


async def test_3d_keeps_case_baseline_manual_change_and_local_reading_separate(db):
    units = await _setup(db)
    _,row,links,practice = await _material(db,units)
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
    practice.learning = Learning(FigureRepository(db),PracticeRepository(db),CaseRepository(db),units.events,units.nodes)
    state = {"params":{"speed":1},"time":1}
    assert await practice.position("n","r","p",case.id,1,state)==2
    assert not await units.events.recent("r",kinds=("figure.experiment",))
    state = {"params":{"speed":3},"time":2}
    assert await practice.position("n","r","p",case.id,2,state)==3
    assert await practice.position("n","r","p",case.id,2,state)==3
    experiment, = await units.events.recent("r",kinds=("figure.experiment",))
    data = (await units.read("n","r"))["units"][0]
    model, = [r for r in data["links"] if r.get("figureId")=="scene"]
    assert model["targets"]==["object/marker"] and model["baseline"]=={"speed":1}
    assert model["params"]=={"speed":3} and model["outputs"][0]["value"]==6
    assert model["evidenceSeq"]==experiment.seq
    assert (await FigureRepository(db).get("n","scene")).state=={}


async def test_revoked_source_and_disputed_attempt_hide_personal_links(db):
    units = await _setup(db)
    _,row,links,practice = await _material(db,units)
    row = await _answer(practice,row,links[0],0,correct=False)
    assert (await units.read("n","r"))["units"][0]["links"]
    dispute = Move("dispute",row.revision,str(uuid4()),row.items[0]["id"])
    await practice.save("n","r","p",dispute)
    assert not (await units.read("n", "r"))["units"]
    await db.execute(delete(DBMessage).where(DBMessage.id=="m"))
    await db.commit()
    assert not (await units.read("n","r"))["units"]
    assert await db.scalar(select(func.count()).select_from(DBCaseSource))==0
