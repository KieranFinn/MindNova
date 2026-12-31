"""知识单元之间的证据隔离与修订，不使用真实资料或模型。"""
from uuid import uuid4

from sqlalchemy import delete

from domain.datetime_utils import utc_now
from domain.evidence import content_revision
from domain.message import Message
from domain.node import Node
from domain.practice import Practice, build_deck
from domain.practice_queue import Move
from domain.region import Region
from infra.db import DBMessage
from infra.mkl_upgrade import ensure_mkl
from infra.repositories.mkl_material import MaterialReader
from infra.repositories import MessageRepository, NodeRepository, RegionRepository
from infra.repositories.practice import PracticeRepository
from infra.repositories.study import StudyRepository
from infra.study_upgrade import ensure_study
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.answer_practice import AnswerPractice
from services.knowledge_units import KnowledgeUnits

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
    raw = {"title":"变化题","items":[
        {"topic":"判断增量","mode":"变式","basis":RULE,"clue":"再加两份","prompt":_walk(i)["given"],
         "answer":{"text":str(i+2),"why":"增加了两份"},
         "others":[{"text":str(i),"why":"遗漏增加的两份"},{"text":str(i+1),"why":"只算了一份"}]}
        for i in range(5)]}
    title,items = build_deck(raw,(),"p",answer_source=SOURCE)
    row = Practice("p","n","m",content_revision(SOURCE),1,title,1,items,[[]],0,[list(range(5))])
    store = PracticeRepository(db)
    await store.insert(row)
    await db.commit()
    service = AnswerPractice(store,units.nodes,units.messages,None,SQLAlchemyUnitOfWork(db),set(),units.events)
    return row,service


async def _answer(service,row,correct=True,hint=False):
    item = row.items[row.order[row.cursor]]
    if hint:
        row = await service.save("n","r","p",Move("hint",row.revision,str(uuid4()),item["id"]))
    choice = (item["correct"]+int(not correct))%3
    action = Move("pick",row.revision,str(uuid4()),item["id"],item["options"][choice]["id"] )
    result = await service.save("n","r","p",action)
    assert await service.save("n","r","p",action) == result
    return result


async def test_revoked_source_and_disputed_attempt_hide_personal_links(db):
    units = await _setup(db)
    row,practice = await _material(db,units)
    row = await _answer(practice,row,correct=False)
    assert (await units.read("n","r"))["units"][0]["links"]
    dispute = Move("dispute",row.revision,str(uuid4()),row.items[0]["id"])
    await practice.save("n","r","p",dispute)
    assert not (await units.read("n", "r"))["units"]
    await db.execute(delete(DBMessage).where(DBMessage.id=="m"))
    await db.commit()
    assert not (await units.read("n","r"))["units"]
