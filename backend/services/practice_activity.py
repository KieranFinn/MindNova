"""作答和查看调用各自的事实接口，不在学习记录中保存模型输入、私人草稿或整张图。"""
from domain.practice import Practice
from domain.practice_queue import Move, assistance
from domain.study import StudyStore


def _base(row: Practice, q: int, number: int, round_no: int) -> dict:
    item = row.items[q]
    return {"questionId": item["id"], "questionVersion": item["version"], "number": number,
            "round": round_no, "group": row.number, "prompt": item["prompt"], "concept": item["topic"],
            "mode": item["mode"]}


async def fact(store: StudyStore, region_id: str, row: Practice, kind: str, evidence: dict,
               operation_id: str, actor: str = "user") -> None:
    await store.record(region_id=region_id, node_id=row.node_id, message_id=row.message_id,
                       source_revision=row.source_revision, kind=kind, subject_id=row.id,
                       version=row.revision, evidence=evidence, operation_id=operation_id, actor=actor)


async def record_move(store: StudyStore, region_id: str, before: Practice, row: Practice, action: Move) -> None:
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
    await fact(store, region_id, row, kind, evidence, action.request_id)
