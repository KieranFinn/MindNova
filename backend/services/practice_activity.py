"""作答和查看调用各自的事实接口，不在学习记录中保存模型输入、私人草稿或整张图。"""
from domain.mkl_material import targets_at
from domain.practice import Practice
from domain.practice_queue import Move, assistance
from domain.study import StudyStore
from services.learning import Learning


def _base(row: Practice, q: int, number: int, round_no: int) -> dict:
    item = row.items[q]
    return {"questionId": item["id"], "questionVersion": item["version"], "number": number,
            "round": round_no, "group": row.number, "prompt": item["prompt"], "concept": item["topic"],
            "mode": item["mode"]}


async def case_evidence(learning: Learning, row: Practice, q: int, case_id: str,
                        choice: int, step: int | None = None) -> dict:
    """只读取这道题的已验证真实引用。图后来有变动不应影响答题本身。"""
    result = await learning.resolve_case(row, case_id)
    if not result or result[0].question != q:
        return {}
    link, figure = result
    try:
        walk = link.walk
        steps = walk["steps"]
        at = link.targets.get(row.items[q]["options"][choice]["id"], 0) if step is None else step
        if not 0 <= at < len(steps):
            return {}
        part = steps[at]
        return {"figureId": figure.id, "figureVersion": figure.version, "framework": link.framework,
                "caseId": link.id, "caseVersion":1, "caseStep": at, "positionRevision":link.revision,
                "mglVersion":1, "melVersion":1, "playerVersion":1,
                "caseTargets":targets_at(figure.spec, part), "caseTime":part.get("at"),
                "caseParams":walk.get("baseline", {}), "caseClue": str(part.get("clue", ""))[:200],
                "caseWhy": str(part.get("why", ""))[:320], "caseResult": str(part.get("result", ""))[:320]}
    except (ValueError, KeyError, TypeError, RecursionError, IndexError):
        return {}


async def fact(store: StudyStore, region_id: str, row: Practice, kind: str, evidence: dict,
               operation_id: str, actor: str = "user") -> None:
    await store.record(region_id=region_id, node_id=row.node_id, message_id=row.message_id,
                       source_revision=row.source_revision, kind=kind, subject_id=row.id,
                       version=row.revision, evidence=evidence, operation_id=operation_id, actor=actor)


async def record_move(store: StudyStore, region_id: str, before: Practice, row: Practice, action: Move,
                      learning: Learning) -> None:
    if action.kind == "retry":
        # 开始新一轮本身不代表又做了一题。
        return
    if action.kind == "dispute":
        q = row.disputed[-1]
        evidence = {"questionId": row.items[q]["id"], "questionVersion": row.items[q]["version"],
                    "prompt": row.items[q]["prompt"], "concept": row.items[q]["topic"]}
        await fact(store, region_id, row, "practice.disputed", evidence, action.request_id)
        return
    pos = before.cursor
    q = before.order[pos]
    item = before.items[q]
    evidence = _base(before, q, pos+1, len(before.rounds))
    evidence["assistance"] = assistance(row, pos)
    kind = {"pick": "practice.answered", "hint": "practice.hint", "reveal": "practice.revealed"}[action.kind]
    if action.kind == "hint":
        evidence["clue"] = item["clue"]
    else:
        opts = item["options"]
        correct = item["correct"]
        evidence.update(options=[o["text"] for o in opts], optionIds=[o["id"] for o in opts],
                        correct=correct, answerWhy=opts[correct]["why"])
        if action.kind == "pick":
            choice = row.rounds[-1][-1]
            prior = sum(order[:len(picks)].count(q) for order, picks in zip(before.orders, before.rounds))
            if item.get("basis"):
                evidence["basis"] = item["basis"]
            evidence.update(attempt=prior+1, optionId=opts[choice]["id"], optionVersion=opts[choice]["version"],
                            choice=choice, explanation=opts[choice]["why"])
            if action.case_id:
                evidence.update(await case_evidence(learning, before, q, action.case_id, choice, action.case_step))
    await fact(store, region_id, row, kind, evidence, action.request_id)


async def record_view(store: StudyStore, region_id: str, row: Practice, learning: Learning,
                      case_id: str, attempt: int, number: int, step: int, operation_id: str) -> None:
    if not 1 <= attempt <= len(row.rounds) or not 1 <= number <= len(row.rounds[attempt-1]):
        raise ValueError("查不到这次作答")
    q = row.orders[attempt-1][number-1]
    choice = row.rounds[attempt-1][number-1]
    linked = await case_evidence(learning, row, q, case_id, choice, step)
    if not linked:
        raise ValueError("案例已更新，请重新读取")
    evidence = {**_base(row, q, number, attempt), **linked}
    await fact(store, region_id, row, "practice.case", evidence, operation_id)
