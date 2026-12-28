"""已核验的图、例、题版本链接。材料提供实例，独立作答只由实际提交的事实证明。"""
from dataclasses import dataclass
from uuid import NAMESPACE_URL, uuid5

from domain.casewalk import normalize_walk
from domain.figures import Figure
from domain.mkl import Unit
from domain.practice import Practice
from domain.practice_case import Case
from domain.study import StudyFact


@dataclass(frozen=True)
class Reference:
    message_id: str
    revision: str
    topic: str
    basis: str
    link: dict
    seqs: tuple[int,...]


def targets_at(spec: dict, step: dict) -> list[str]:
    """二维下标和三维 id 只在其框架与内容版本内有意义。"""
    if "nodes" in spec:
        return ["node/" + str(step["node"])]
    kind = "object/" if "objects" in spec else "value/"
    return [kind + str(k) for k in step.get("focus",[])]


def locate(figure: Figure, case: Case, step: int) -> dict:
    if figure.id != case.figure_id or figure.framework != case.framework or not any(
            a.message_id == case.message_id and a.version <= figure.version for a in figure.anchors):
        raise ValueError("图解版本或出处不一致")
    walk = normalize_walk(figure.spec, case.walk)
    if type(step) is not int or not 0 <= step < len(walk["steps"]):
        raise ValueError("步骤已不可用")
    part = walk["steps"][step]
    return {
        "caseStep":step, "targets":targets_at(figure.spec,part), "clue":part["clue"], "why":part["why"],
        "result":part["result"], "baseline":walk.get("baseline",{}), "time":part.get("at"),
    }


def identify(practice: Practice, fact: StudyFact) -> tuple[int,int] | None:
    if (fact.kind != "practice.answered" or fact.actor != "user" or fact.mode != "live"
            or practice.id != fact.subject_id or practice.node_id != fact.node_id or fact.message_id != practice.message_id
            or fact.source_revision != practice.source_revision):
        return None
    e = fact.evidence
    attempt, number = e.get("round"), e.get("number")
    if type(attempt) is not int or not 1 <= attempt <= len(practice.rounds):
        return None
    order, choices = practice.orders[attempt-1], practice.rounds[attempt-1]
    if type(number) is not int or not 1 <= number <= len(choices):
        return None
    q, choice = order[number-1], choices[number-1]
    item = practice.items[q]
    option = item["options"][choice]
    if (q in practice.disputed or item["id"] != e.get("questionId") or e.get("questionVersion") != item["version"]
            or option["id"] != e.get("optionId") or e.get("optionVersion",1) != option["version"]
            or choice != e.get("choice") or e.get("prompt") != item["prompt"]):
        return None
    return q, choice


def text_reference(row: Practice, index: int, choice: int, fact: StudyFact) -> dict:
    item = row.items[index]
    option = item["options"][choice]
    return {"practiceId":row.id, "messageId":row.message_id, "questionId":item["id"], "questionVersion":item["version"],
            "optionId":option["id"], "optionVersion":option["version"], "example":item["prompt"],
            "number":fact.evidence["number"], "round":fact.evidence["round"], "group":row.number,
            "status":"text", "reason":"题内文字解析", "answerSeq":fact.seq}


def add_material(units: dict[str,Unit], materials: list[Reference], node_id: str) -> list[dict]:
    """相同来源的材料仍须能核对原句或明确关联。题名和相邻位置不能证明两个主张等价。"""
    sections: dict[str,dict] = {}
    by_source: dict[str,list[Unit]] = {}
    for unit in units.values():
        if unit.allowed and unit.card.node_id == node_id:
            by_source.setdefault(unit.card.source_message_id,[]).append(unit)
    for material in materials:
        choices = by_source.get(material.message_id,[])
        linked = [u.presentation for u in choices if material.basis and
                  (material.basis in u.body or len(u.body) >= 8 and u.body in material.basis)]
        association = "原句"
        if not linked and len(choices)==1:
            linked = [choices[0].presentation]
            association = "同一回答，未核对是否同一规则"
        if not linked:
            # 仅在本次阅读时构建题内考点。没有明确的共同依据时，按题目身份分开，绝不以同名自动合并。
            owner = material.basis or material.link["questionId"]
            key = str(uuid5(NAMESPACE_URL,f"mindnova/topic/{material.message_id}/{material.revision}/{owner}"))
            ref = {"nodeId":node_id, "messageId":material.message_id, "sourceRevision":material.revision}
            if material.basis:
                ref["quote"] = material.basis
            linked = [sections.setdefault(key, {
                "id":key,"version":1,"nodeId":node_id,"kind":"练习考点","claim":material.basis or material.topic,
                "conditions":[],"boundaries":[],"examples":[],"origin":"练习原句" if material.basis else "题目考点",
                "locked":True,"cardIds":[],"sources":[ref],"relations":[],"links":[],"evidenceSeqs":[],
                "change":"仅供回看，未写入正式卡",
            })]
            association = "已核对来源" if material.basis else "题内材料"
        for dest in linked:
            for seq in material.seqs:
                if seq not in dest["evidenceSeqs"] and len(dest["evidenceSeqs"])<24:
                    dest["evidenceSeqs"].append(seq)
            links = dest["links"]
            if "caseId" not in material.link and any(v["questionId"]==material.link["questionId"] for v in links):
                continue
            if len(links)<18 and not any((v["questionId"],v.get("caseId")) ==
                                          (material.link["questionId"],material.link.get("caseId")) for v in links):
                links.append({**material.link, "association":association})
    return list(sections.values())
