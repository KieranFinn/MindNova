"""练习队首、候选排序和本地复验。服务器只按一次动作向前推进，客户端不能重写历史。"""
from dataclasses import dataclass, replace

from domain.operation import fingerprint_of
from domain.practice import COACH_DIRECTIONS, INITIAL, LOW_WATER, MAX_ITEMS, MAX_ROUNDS, REFILL, Practice, legacy_order

_ASSISTANCE = frozenset(("unknown", "hint", "revealed"))


@dataclass(frozen=True)
class Move:
    kind: str
    revision: int
    request_id: str
    question_id: str | None = None
    option_id: str | None = None
    case_id: str | None = None
    case_step: int | None = None

    @property
    def receipt(self) -> str:
        return fingerprint_of(vars(self))


def validate(row: Practice) -> None:
    """历史按原顺序读。验证不重跑新队列策略，保证策略变化后仍能还原。"""
    size = len(row.items)
    if (not isinstance(row.rounds, list) or not 1 <= len(row.rounds) <= MAX_ROUNDS
            or not isinstance(row.orders, list) or not isinstance(row.helps, list)
            or len(row.orders) != len(row.rounds) or len(row.helps) != len(row.rounds)
            or type(row.cursor) is not int or type(row.legacy) is not bool
            or type(row.additions) is not int or not 0 <= row.additions <= size
            or not isinstance(row.disputed, list) or len(row.disputed) > size
            or any(type(q) is not int or not 0 <= q < size for q in row.disputed)
            or not isinstance(row.receipt, str) or len(row.receipt) > 180):
        raise ValueError("练习进度无效")
    allowed_keys = {str(n): n for n in range(size+1)}
    for i, (picks, order, assists) in enumerate(zip(row.rounds, row.orders, row.helps)):
        if (not isinstance(picks, list) or not isinstance(order, list) or not isinstance(assists, dict)
                or not 1 <= len(order) <= size+1 or len(picks) > len(order)
                or any(type(q) is not int or not 0 <= q < size for q in order)
                or any(type(p) is not int or not 0 <= p < 3 for p in picks)
                or any(k not in allowed_keys or allowed_keys[k] >= min(len(picks)+1, len(order)) or v not in _ASSISTANCE
                       for k, v in assists.items())
                or i < len(row.rounds)-1 and len(order) != len(picks)):
            raise ValueError("练习顺序无效")
    if len(set(row.disputed)) != len(row.disputed) or row.cursor != len(row.rounds[-1]):
        raise ValueError("进度不连续")
    advice = row.advice
    if (type(row.supplied_at) is not int or not 0 <= row.supplied_at <= len(row.rounds[0])
            or not isinstance(advice, list) or advice and (
                len(advice) != 3 or type(advice[0]) is not int or not 1 <= advice[0] <= len(row.rounds[0])
                or type(advice[1]) is not int or advice[1] not in row.orders[0][:advice[0]]
                or not isinstance(advice[2], str) or advice[2] not in COACH_DIRECTIONS)):
        raise ValueError("练习建议无效")


def assistance(row: Practice, position: int, round_number: int = -1) -> str:
    helped = row.helps[round_number].get(str(position))
    if helped:
        return helped
    order = row.orders[round_number]
    if (round_number if round_number >= 0 else len(row.orders)+round_number) > 0 or order[position] in order[:position]:
        return "retry"
    return "none"


def _review(row: Practice) -> list[int]:
    """同一道题复验后保留最新表现。旧尝试和第一次解释仍可回看。"""
    latest = {q: (i, p) for i, (q, p) in enumerate(zip(row.order, row.rounds[-1])) if q not in row.disputed}
    return [q for q, (i, p) in latest.items()
            if p != row.items[q]["correct"] or assistance(row, i) in ("hint", "revealed")]


def _reorder(row: Practice, given: int) -> list[int]:
    # 已经露出的题不可被补题挤走。只处理本次答完题后还没有出现的队尾。
    order = list(row.order)
    pos, q = row.cursor, order[row.cursor]
    picks = [*row.rounds[-1], given]
    if row.legacy:
        return legacy_order(row.items, order, picks)
    if len(row.rounds) > 1:
        return order
    item = row.items[q]
    seen_before = q in order[:pos]
    struggled = given != item["correct"] or assistance(row, pos) in ("hint", "revealed")
    if struggled and not seen_before and q not in row.disputed:
        # 新情境优先。提示后答对时先间隔一道，避免把立即重复记忆当成独立通过。
        same = [j for j in order[pos+1:] if row.items[j]["topic"] == item["topic"]
                and j not in order[:pos+1] and j not in row.disputed]
        if same:
            repeated = any(row.items[j]["topic"] == item["topic"] and row.items[j]["correct"] != picks[i]
                           for i, j in enumerate(order[:pos]))
            target = next((j for j in same if repeated and row.items[j]["mode"] == "前置"), same[0])
            order.remove(target)
            order.insert(pos + (2 if given == item["correct"] else 1), target)
    if (pos+1 == len(order) and not row.additions and len(order) == len(row.items)
            and len(order) >= 3 and not seen_before):
        # 无模型时最多安排一次间隔复验。旧题明确标注，不能记作新情境的独立尝试。
        pending = _review(row)
        for earlier in pending:
            if earlier not in order[:-2]:
                continue
            topic = row.items[earlier]["topic"]
            if any(row.items[later]["topic"] == topic and row.items[later]["correct"] == picks[i]
                   and i > order.index(earlier) and assistance(row, i) == "none"
                   for i, later in enumerate(order)):
                continue
            order.append(earlier)
            break
    return order


def apply(row: Practice, move: Move) -> Practice:
    if move.revision != row.revision:
        raise ValueError("本次动作所属的进度已更新")
    if move.kind != "pick" and (move.case_id is not None or move.case_step is not None):
        raise ValueError("只有实际选择可引用配套图解")
    next_row = replace(row, revision=row.revision+1, receipt=move.receipt)
    if move.kind == "retry":
        if row.cursor != len(row.order) or len(row.rounds) >= MAX_ROUNDS or move.question_id or move.option_id:
            raise ValueError("练习仍有未答题目")
        order = _review(row) or [q for q in range(len(row.items)) if q not in row.disputed]
        if not order:
            raise ValueError("暂无可复练的题目")
        return replace(next_row, cursor=0, rounds=[*row.rounds, []], orders=[*row.orders, order], helps=[*row.helps, {}])
    if move.kind == "dispute" and not move.option_id:
        used = {q for order, picks in zip(row.orders, row.rounds) for q in order[:len(picks)]}
        q = next((j for j in used if row.items[j]["id"] == move.question_id), None)
        if q is None or q in row.disputed:
            raise ValueError("要标记的题目已变动")
        # 只在本次明确标记的题也是待复验项时跳过它，避免强迫再次选择存疑选项。
        tail = [j for j in row.order[row.cursor:] if j != q]
        order = [*row.order[:row.cursor], *tail]
        if not order:
            return replace(next_row, disputed=[*row.disputed, q], rounds=row.rounds[:-1], orders=row.orders[:-1],
                           helps=row.helps[:-1], cursor=len(row.rounds[-2]))
        aids = {k: v for k, v in row.helps[-1].items() if int(k)<row.cursor or row.order[row.cursor]!=q}
        return replace(next_row, disputed=[*row.disputed, q], orders=[*row.orders[:-1], order],
                       helps=[*row.helps[:-1], aids])
    if row.cursor >= len(row.order):
        raise ValueError("当前轮已完成")
    item = row.items[row.order[row.cursor]]
    if move.question_id != item["id"]:
        raise ValueError("当前题目已变动")
    if move.kind in ("hint", "reveal") and not move.option_id:
        key = str(row.cursor)
        current = row.helps[-1].get(key)
        if current == "revealed" or move.kind == "hint" and current:
            raise ValueError("提示已记录")
        if move.kind == "hint" and not item["clue"]:
            raise ValueError("这道题没有独立提示")
        mode = "hint" if move.kind == "hint" else "revealed"
        return replace(next_row, helps=[*row.helps[:-1], {**row.helps[-1], key:mode}])
    choice = next((i for i, o in enumerate(item["options"]) if o["id"] == move.option_id), None)
    if move.kind != "pick" or choice is None:
        raise ValueError("本次选择不属于当前题目")
    return replace(next_row, rounds=[*row.rounds[:-1], [*row.rounds[-1], choice]], cursor=row.cursor+1,
                   orders=[*row.orders[:-1], _reorder(row, choice)])


def offer_preload(row: Practice) -> bool:
    return (not row.legacy and len(row.rounds) == 1 and not row.additions and len(row.items) >= INITIAL
            and row.cursor < len(row.order) and len(row.items) <= MAX_ITEMS-REFILL)


def can_extend(row: Practice, *, automatic: bool) -> bool:
    if (row.legacy or len(row.rounds) != 1 or len(row.items) > MAX_ITEMS-REFILL or row.cursor < 1
            or len(row.order)-row.cursor > LOW_WATER):
        return False
    if not automatic:
        return True
    if not offer_preload(row):
        return False
    # 连续受挫时不再自动加量。先留出澄清机会。
    return not struggling(row)


def struggling(row: Practice) -> bool:
    recent = list(zip(row.order, row.rounds[0]))[-3:]
    return len(recent) == 3 and all(q not in row.disputed and row.items[q]["correct"] != p for q, p in recent)


def can_supply(row: Practice, lead: int) -> bool:
    return (not row.legacy and len(row.rounds) == 1 and row.cursor > row.supplied_at
            and 1 <= lead <= 8 and len(row.order)-row.cursor <= lead
            and row.order[row.cursor-1] not in row.disputed and not struggling(row))


def guidance(row: Practice) -> list[dict]:
    """用户明示续题时仅出站最多两个待复验考点，不发具体选择、次数、分数和本机标识。"""
    topics = []
    for q in reversed(_review(row)):
        topic = row.items[q]["topic"]
        if any(t["concept"] == topic for t in topics):
            continue
        attempts = sum(row.items[n]["topic"] == topic and p != row.items[n]["correct"]
                       for n, p in zip(row.order, row.rounds[-1]) if n not in row.disputed)
        topics.append({"concept":topic, "direction":"前置" if attempts > 1 else "变式"})
        if len(topics) == 2:
            break
    return topics


def extend(row: Practice, items: list[dict]) -> Practice:
    # 补题只追加到尾部，不修改作答修订号。已发出的操作仍按题目和选项编号核验。
    indices = range(len(row.items), len(row.items)+len(items))
    order = [*row.order, *indices]
    return replace(row, items=[*row.items, *items], orders=[*row.orders[:-1], order], additions=row.additions+1)
