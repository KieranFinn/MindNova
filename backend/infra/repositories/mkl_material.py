"""按本人已答试题读取精确版本。一个不适用的案例不得使同一题的其他角度失效。"""
from collections import defaultdict
from dataclasses import replace

from sqlalchemy import select

from domain.evidence import content_revision
from domain.mkl_material import Reference, identify, locate, text_reference
from infra.mkl_schema import DBCaseSource
from infra.repositories.base import SQLiteRepository
from infra.repositories.figures import FigureRepository
from infra.repositories.practice import _read
from infra.repositories.practice_cases import CaseRepository
from infra.schema import DBPractice, DBPracticeCase

_BAD = (KeyError, ValueError, TypeError, AttributeError, ArithmeticError, RecursionError, IndexError)


class MaterialReader(SQLiteRepository):
    async def read(self, facts, messages):
        self.figures = FigureRepository(self.db)
        self.current = {}
        self.archive = {}
        proofs = {}
        attempts = []
        experiments = defaultdict(list)
        for fact in facts:
            source = messages.get(fact.message_id)
            if (not source or fact.actor != "user" or source.node_id != fact.node_id
                    or content_revision(source.content) != fact.source_revision):
                continue
            e = fact.evidence
            case_id = e.get("caseId")
            if isinstance(case_id,str) and type(e.get("figureVersion")) is int:
                if fact.kind == "figure.experiment":
                    experiments[case_id].append(fact)
                elif fact.kind in ("practice.case","practice.answered"):
                    number, attempt = e.get("number"), e.get("round")
                    if type(number) is int and type(attempt) is int:
                        proofs.setdefault((fact.subject_id,case_id,attempt,number),fact)
            if fact.kind == "practice.answered":
                attempts.append(fact)
        if not attempts:
            return [], False
        keys = list(dict.fromkeys(f.subject_id for f in attempts))
        decks = {}
        for row in await self.db.scalars(select(DBPractice).where(DBPractice.id.in_(keys[:18]),
                                    DBPractice.node_id==attempts[0].node_id,DBPractice.message_id.in_(messages))):
            try:
                decks[row.id] = _read(row)
            except _BAD:
                continue
        # 先筛出有实际作答的组，避免为整段对话逐题读取路径或重复解析一张图。
        anchors = {row.case_id:row for row in await self.db.scalars(select(DBCaseSource)
                   .join(DBPracticeCase,DBPracticeCase.id==DBCaseSource.case_id)
                   .where(DBPracticeCase.practice_id.in_(decks)))}
        cases, questions = defaultdict(list),defaultdict(set)
        for event in attempts:
            row = decks.get(event.subject_id)
            if row and (answered := identify(row,event)):
                questions[row.id].add(answered[0])
        for p in decks.values():
            for case in await CaseRepository(self.db).cases(p,questions=questions[p.id]):
                cases[p.id,case.question_id].append(case)
        output, visited = [], set()
        for fact in attempts:
            row = decks.get(fact.subject_id)
            if not row or not (match := identify(row, fact)):
                continue
            q, choice = match
            item = row.items[q]
            question = item["id"]
            result = text_reference(row,q,choice,fact)
            basis = item.get("basis","")
            if basis not in messages[row.message_id].content:
                basis = ""
            references = []
            if question not in visited:
                visited.add(question)
                for case in cases[row.id,question][:6]:
                    proof = proofs.get((row.id,case.id,result["round"],result["number"]))
                    if (proof and (proof.message_id != row.message_id or proof.source_revision != row.source_revision
                            or proof.evidence.get("questionId") != question)):
                        proof = None
                    # 主动调参的版本可以不同于首次播放。只选同一题同一框架的真实操作。
                    calibrated = next((f for f in experiments[case.id] if f.seq>=fact.seq and f.message_id==row.message_id
                                       and f.evidence.get("practiceId")==row.id and f.subject_id==case.figure_id
                                       and f.evidence.get("framework")==case.framework), None)
                    event = calibrated if calibrated and (not proof or calibrated.seq>proof.seq) else proof
                    try:
                        ref = await self._link(result, case, anchors.get(case.id), event)
                    except _BAD:
                        ref = None
                    if ref:
                        seqs = [fact.seq]
                        if calibrated:
                            seqs.append(calibrated.seq)
                        references.append((ref,tuple(seqs)))
                if not references and fact.evidence.get("caseId"):
                    result.update(status="missing",reason="当时的案例或目标已不可核对，保留原题。")
            for link, seqs in references or [(result,(fact.seq,))]:
                output.append(Reference(row.message_id,row.source_revision,item["topic"],basis,link,seqs))
            if len(output) >= 100:
                return output, True
        return output, len(keys)>18

    async def _link(self, base, case, source, fact):
        proof = fact.evidence if fact else {}
        if fact:
            if (proof.get("figureId") != case.figure_id or proof.get("framework") != case.framework
                    or proof.get("caseId") != case.id or proof.get("caseVersion",1) != 1
                    or proof.get("mglVersion",1) != 1 or proof.get("melVersion",1) != 1):
                return None
            version = proof.get("figureVersion")
        elif source:
            version = source.figure_version
        else:
            # 只有索引没有版本的老案例仍能在练习中按框架打开。这里不推测它诞生时的版号。
            return None
        key = case.figure_id
        if key not in self.current:
            if len(self.current) >= 16:
                return None
            self.current[key] = await self.figures.get(case.node_id, key)
        current = self.current[key]
        if not current or type(version) is not int or not 1 <= version <= current.version:
            return None
        cached = (key,version)
        if cached not in self.archive:
            if len(self.archive)>=24:
                return None
            if current.version == version:
                self.archive[cached] = current
            else:
                old, = await self.figures.versions(current,version)
                self.archive[cached] = replace(current,version=version,spec=old.spec,state=old.state)
        actual = self.archive[cached]
        position = proof.get("state") if fact else case.state
        tour = position.get("tour",{}) if isinstance(position,dict) else {}
        step = proof.get("caseStep", tour.get("index", 0))
        part = locate(actual,case,step)
        if "caseTargets" in proof and proof["caseTargets"] != part["targets"]:
            return None
        archived = version != current.version or case.framework != current.framework
        link = {**base, "status":"archived" if archived else "available", "caseId":case.id, "caseVersion":1,
                "figureId":key, "figureVersion":version, "framework":case.framework,
                "melVersion":1, "mglVersion":1, **part,
                "reason":"旧版图解" if archived else "已核对图中目标和案例步骤"}
        if source:
            link["initialFigureVersion"] = source.figure_version
        if fact:
            link["evidenceSeq"] = fact.seq
            if fact.kind == "figure.experiment":
                link["params"] = proof.get("params",{})
                link["outputs"] = proof.get("outputs",[])
        return link
