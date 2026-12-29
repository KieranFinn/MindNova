"""题目和选项一经发布即固定。顺序、辅助与尝试独立演进，旧六题可原样恢复。"""
from dataclasses import dataclass, field
from random import SystemRandom
from typing import Protocol
from unicodedata import normalize
from uuid import NAMESPACE_URL, uuid5

# 内容发布策略不参与历史读取。MAX_ITEMS 只是单个存储片段的上界。
INITIAL = 5
REFILL = 2
LOW_WATER = 2
MAX_ITEMS = 32
MAX_ROUNDS = 128
_MAX_STEM = 420
_OLD_MODES = ("巩固", "巩固", "迁移", "迁移", "辨析", "探索")
COACH_DIRECTIONS = frozenset((*_OLD_MODES, "前置", "变式", "复验"))


@dataclass(frozen=True)
class Entry:
    id: str
    node_id: str
    message_id: str
    source_revision: str
    number: int
    title: str
    revision: int


@dataclass(frozen=True)
class Practice(Entry):
    items: list[dict]
    rounds: list[list[int]]
    cursor: int
    # orders 固定本轮的显示顺序。完成的题只留在原位置，队尾可追加新题。
    orders: list[list[int]] = field(default_factory=list)
    helps: list[dict[str, str]] = field(default_factory=lambda: [{}])
    legacy: bool = False
    disputed: list[int] = field(default_factory=list)
    additions: int = 0
    receipt: str = ""
    # 首轮内的补题水位、最近一次本机分析。仅保留题号、位置与方向，不保存模型原文。
    supplied_at: int = 0
    advice: list = field(default_factory=list)

    @property
    def order(self) -> list[int]:
        return self.orders[-1]


class PracticeStore(Protocol):
    async def entries(self, node_id: str) -> list[Entry]: ...
    async def get(self, node_id: str, key: str) -> Practice | None: ...
    async def recent(self, node_id: str, message_id: str, revision: str, limit: int = 3,
                     *, at: int | None = None) -> list[Practice]: ...
    async def insert(self, practice: Practice) -> None: ...
    async def advance(self, practice: Practice, updated: Practice, *, append: bool = False) -> bool: ...


def _text(value: object, limit: int) -> str:
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit:
        raise ValueError("题目或解析不完整")
    text = value.strip()
    if any(ord(char) < 32 and char not in "\n\t\r" for char in text):
        raise ValueError("无法显示的字符")
    text.encode("utf-8")
    return text


def _identity(text: str) -> str:
    return "".join(normalize("NFKC", text).split())


def _id(deck: str, index: int, option: int = -1) -> str:
    # 旧记录也能无写入地取得相同编号。新编号属于题库位置，不随显示顺序、轮次变化。
    return str(uuid5(NAMESPACE_URL, f"mindnova/practice/{deck}/{index}/{option}"))


def _tag(raw: dict, deck: str, index: int, option: int = -1) -> dict:
    key = _id(deck, index, option)
    if raw.get("id", key) != key or raw.get("version", 1) != 1:
        raise ValueError("练习版本不匹配")
    return {"id": key, "version": 1}


def _option(raw: object, deck: str, index: int, option: int) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("选项格式不完整")
    return {**_tag(raw, deck, index, option), "text": _text(raw.get("text"), 200), "why": _text(raw.get("why"), 320)}


def _item(raw: object, deck: str, index: int, *, legacy: bool) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("题目不完整")
    options = raw.get("options")
    correct = raw.get("correct")
    if not isinstance(options, list) or len(options) != 3 or type(correct) is not int or not 0 <= correct < 3:
        raise ValueError("每道题都需要三个选项和唯一答案")
    options = [_option(row, deck, index, i) for i, row in enumerate(options)]
    if any(len({_identity(o[field]) for o in options}) != 3 for field in ("text", "why")):
        raise ValueError("选项或解析重复")
    prompt = _text(raw.get("prompt"), _MAX_STEM)
    clue = raw.get("clue")
    mode = _OLD_MODES[index] if legacy else raw.get("mode")
    if not isinstance(mode, str) or mode not in COACH_DIRECTIONS:
        raise ValueError("题目类型无效")
    bridge = raw.get("bridge")
    basis = raw.get("basis")
    return {
        **_tag(raw, deck, index), "mode": mode,
        **({"basis":basis} if isinstance(basis,str) and 8 <= len(basis) <= 180 else {}),
        "topic": _text(raw.get("topic"), 56),
        "prompt": prompt,
        "clue": clue if isinstance(clue, str) and 0 < len(clue.strip()) <= 140 and clue in prompt else "",
        "options": options, "correct": correct,
        "bridge": _text(bridge, 260) if bridge or mode == "探索" else "",
    }


def checked_items(items: object, deck: str, avoid: tuple[str, ...] = (), *,
                  offset: int = 0, legacy: bool = False) -> list[dict]:
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS-offset or legacy and len(items) != len(_OLD_MODES):
        raise ValueError("缺少题目")
    result = [_item(row, deck, i+offset, legacy=legacy) for i, row in enumerate(items)]
    stems = {_identity(item["prompt"]) for item in result}
    if len(stems) != len(result) or stems.intersection(map(_identity, avoid)):
        raise ValueError("题目重复")
    return result


def build_deck(raw: dict, avoid: tuple[str, ...], deck: str, *, offset: int = 0,
               answer_source: str = "", batch: int | None = None) -> tuple[str, list[dict]]:
    """只接受题干与正反对照。完整洗牌后保存成不可变题库，所有用户界面按同一选项编号索引。"""
    title = _text(raw.get("title"), 72)
    source = raw.get("items")
    size = batch if batch is not None else REFILL if offset else INITIAL
    if not 1 <= size <= INITIAL or offset + size > MAX_ITEMS:
        raise ValueError("本批题量无效")
    if not isinstance(source, list) or not source or len(source) > size:
        raise ValueError("没有符合要求的题目")
    if len(source) < size and raw.get("insufficient") is not True:
        raise ValueError("练习没有生成完整")
    rng = SystemRandom()
    positions = [n % 3 for n in range(size)]
    rng.shuffle(positions)
    # 轮换最后一题的位置，避免不同短批次总是缺少 C。
    start = rng.randrange(3)
    items = []
    for index, question in enumerate(source):
        if not isinstance(question, dict) or not isinstance(question.get("others"), list) or len(question["others"]) != 2:
            raise ValueError("缺少对照选项")
        correct = (positions[index] + start) % 3
        options = []
        for option in [*question["others"], question.get("answer")]:
            if not isinstance(option, dict):
                raise ValueError("选项内容不完整")
            options.append({"text": option.get("text"), "why": option.get("why")})
        answer = options.pop()
        rng.shuffle(options)
        options.insert(correct, answer)
        mode = question.get("mode")
        safe = {k: question.get(k) for k in ("topic", "prompt", "clue", "bridge")}
        basis = question.get("basis")
        if isinstance(basis,str) and 8 <= len(basis) <= 180 and basis in answer_source:
            safe["basis"] = basis
        items.append({**safe, "options": options, "correct": correct, "mode": mode})
    return title, checked_items(items, deck, avoid, offset=offset)


def legacy_order(items: list[dict], order: list[int], picks: list[int]) -> list[int]:
    """1.13.7 的调序规则只用于老六题。先定当时出题顺序再解释选择，不能按新算法倒推。"""
    if len(order) != len(items):
        return list(order)
    order = list(range(len(items)))
    for pos, choice in enumerate(picks):
        q = order[pos]
        if (q in (0, 1) and choice != items[q]["correct"]
                and items[q]["topic"] == items[q+2]["topic"]):
            order.remove(q+2)
            order.insert(pos+1, q+2)
    return order


def legacy_progress(items: list[dict], rounds: list[list[int]]) -> tuple[list[list[int]], list[dict[str, str]]]:
    all_ids = list(range(len(items)))
    orders, helps, order = [], [], all_ids
    for picks in rounds:
        if not isinstance(picks, list) or len(picks) > len(order):
            raise ValueError("旧练习记录无效")
        order = legacy_order(items, order, picks)
        orders.append(order)
        helps.append({str(pos): "unknown" for pos in range(len(picks))})
        order = [q for q, p in zip(order, picks) if items[q]["correct"] != p] or all_ids
    return orders, helps
