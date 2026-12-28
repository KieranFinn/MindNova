"""Big Bang 的本地可用性。两个可核对的观察 + 差异 + 未说明的共同条件，缺一即安静。"""
from collections import Counter, defaultdict, deque
from dataclasses import dataclass
from typing import Iterable

from domain.analysis import BigBangReport
from domain.bigbang_material import Moment, materials, reading, terms
from domain.datetime_utils import naive_utc
from domain.message import Message
from domain.node import Node
from domain.operation import fingerprint_of
from domain.study import StudyFact

POLICY = "evidence-pair-2"
_REASON = {
    "experiment": "两次实验改动了不同的量。把条件放在一起，能否分清各自的作用？",
    "transfer": "同一概念在两种情境下出现了不同的独立作答。哪一条前提改变了？",
    "boundary": "两条思路指向同一个问题，其中一条提出了反例。可以一起检验它的适用边界。",
    "condition": "两次验证有一个共同条件。对照各自固定和改变的量，可能看出此前漏掉的前提。",
    "prediction": "一处独立尝试和另一处追问指向同一条规则。换个条件还能得到原来的结果吗？",
}
_ACTION = {"chat": "追问", "practice": "独立作答", "experiment": "参数实验"}


@dataclass(frozen=True)
class Opportunity:
    kind: str
    left: Moment
    right: Moment
    context: tuple[Moment, ...] = ()

    @property
    def pair(self) -> tuple[Moment, Moment]:
        return self.left, self.right

    @property
    def reason(self) -> str:
        return _REASON[self.kind]

    @property
    def key(self) -> str:
        return fingerprint_of({"type": self.kind, "sides": sorted(s.signature for s in self.pair)})

    @property
    def checks(self) -> tuple[int, ...]:
        return tuple(s.seq for s in self.pair if s.action != "chat")

    @property
    def anchors(self) -> list[dict]:
        return [{"label": _ACTION[s.action], "seq": s.seq, "messageId": s.turn.answer.id} for s in self.pair]

    def packet(self, nodes: dict[str, Node]) -> tuple[dict, dict[str, str]]:
        aliases = {}
        for s in sorted((*self.context, *self.pair), key=lambda m: naive_utc(m.turn.question.created_at)):
            for msg in (s.turn.question, s.turn.answer):
                aliases.setdefault(msg.id, f"m{len(aliases) + 1}")
        payload = {
            "对照线索": self.reason,
            "前因": [reading(s, aliases, nodes[s.node]) for s in self.context],
            "先后两侧": [reading(s, aliases, nodes[s.node]) for s in self.pair],
        }
        return payload, {alias: mid for mid, alias in aliases.items()}


def _specific(a: frozenset[str], b: frozenset[str]) -> bool:
    # 共享用于召回，差异用于排除仅换语气、复述同一件事的情况。
    return bool(a - b and b - a) and len(a & b) * 4 < 3 * len(a | b)


def _contrast(a: Moment, b: Moment) -> str | None:
    aa, bb = a.action, b.action
    common = a.focus & b.focus
    if aa == bb == "experiment":
        # 不能让在同一组参数上连续拖动、加量再撤销冒充两次独立对照。
        if not (set(a.condition) - set(b.condition) and set(b.condition) - set(a.condition)):
            return None
        if a.turn.id == b.turn.id:
            # 仅凭同一个问题下的操作，需要有共同的可观察量与不同结果。
            first, second = (s.payload.get("记录的输出", {}) for s in (a, b))
            if not any(first[key] != second[key] for key in first.keys() & second.keys()):
                return None
        if a.source != b.source:
            # 两张无关的图也可能恰有相同的 x、y 键。不能直接把它们当作同一物理量。
            same = a.payload["初值"].keys() & b.payload["初值"].keys()
            if not common or not any(len(key) > 2 for key in same):
                return None
        elif a.payload["调整后"] == b.payload["调整后"]:
            return None
        return "experiment"
    if not common:
        return None
    if aa == bb == "practice":
        if a.condition == b.condition or not _specific(terms(a.payload["题干"]), terms(b.payload["题干"])):
            return None
        # 同题组的一对选项分歧通常已有即时解析，只有迁移到另一问答或独立题组才综合。
        if a.source == b.source or (a.focus != b.focus and len(common) < 2):
            return None
        return "transfer"
    if a.turn.id == b.turn.id or not _specific(a.focus, b.focus):
        return None
    if aa == bb == "chat":
        # 两次随便的“为什么”不产生入口。两侧都需深入到条件、机制或验证；
        # 单分支必须另有实际验证，不能因为字数或树高出现。
        deep = {"condition", "test", "measure"}
        if not all(s.tags & deep and len(s.tags) >= 2 for s in (a, b)):
            return None
        if not a.seq or not b.seq:
            # 无可靠步骤号的原文仍可作为背景，不能单独触发一次新机会。
            return None
        tags = a.tags | b.tags
        if not tags & {"mechanism", "test"}:
            return None
        if "counter" in tags and "counter" not in (a.tags & b.tags):
            return "boundary"
        if a.node == b.node and "test" not in tags:
            return None
        if "condition" in tags and ("test" in tags or "measure" in tags):
            return "condition"
        return None
    chat = a if aa == "chat" else b
    if chat.action == "chat" and not (chat.seq and {"test", "condition", "counter"} & chat.tags and len(chat.tags) >= 2):
        return None
    if a.node == b.node and "counter" not in chat.tags and "test" not in chat.tags:
        return None
    return "prediction"


def _postings(records: Iterable[Moment]) -> list[tuple[Moment, Moment]]:
    """仅比较共享入口的观察。保留稀有入口和最近的局部邻居，避免全区域两两比较。"""
    stream = list(records)
    freq = Counter(term for row in stream for term in row.focus)
    postings = defaultdict(lambda: deque(maxlen=6))
    pairs = []
    for i, row in enumerate(stream):
        keys = sorted(row.focus, key=lambda t: (freq[t], -len(t), t))[:14]
        if row.action == "experiment":
            keys.append("@" + row.source)
        if row.action == "practice":
            keys.append("#" + row.payload["概念"])
        seen = set()
        for key in keys:
            for j in reversed(postings[key]):
                if j not in seen and len(seen) < 16:
                    pairs.append((stream[j], row))
                    seen.add(j)
            postings[key].append(i)
    return pairs


class Familiar:
    """已经在同一处说过的对照只作排除依据。不向模型发送这些资料。"""
    def __init__(self, snippets: Iterable[str]):
        self.by_term = defaultdict(set)
        for i, text in enumerate(snippets):
            for term in terms(text):
                self.by_term[term].add(i)

    def _mentions(self, words: frozenset[str] | set[str]) -> set[int]:
        # 至少两个不同的词，或唯一的一个明确词，才认为某一侧已被提到。
        hits = Counter(i for word in words for i in self.by_term.get(word, ()))
        return {i for i, n in hits.items() if n >= min(len(words), 2)}

    def covered(self, a: Moment, b: Moment) -> bool:
        if a.action == b.action == "experiment":
            left, right = set(a.condition) - set(b.condition), set(b.condition) - set(a.condition)
            raw = [x.casefold() for x in left | right]
            return len(raw) >= 2 and all(len(x) > 2 for x in raw) and bool(
                set.intersection(*(self.by_term.get(x, set()) for x in raw))
            )
        if a.action == b.action == "practice":
            x, y = terms(a.payload["题干"]), terms(b.payload["题干"])
        else:
            x, y = a.focus, b.focus
        return bool(self._mentions(x - y) & self._mentions(y - x) & self._mentions(a.focus & b.focus))


def _context(a: Moment, b: Moment, stream: list[Moment]) -> tuple[Moment, ...]:
    attached = {a.turn.id, b.turn.id}
    context = []
    for target in (a, b):
        for row in reversed(stream):
            if (row.node == target.node and row.turn.id not in attached and row.action == "chat"
                    and row.at < target.at and row.focus & target.focus):
                context.append(row)
                attached.add(row.turn.id)
                break
    return tuple(sorted(context, key=lambda s: s.at))


def choose(
    nodes: list[Node], messages: list[Message], events: list[StudyFact], steps: dict[str, int],
    reports: list[BigBangReport], explanations: list[str], linked: set[frozenset[str]],
) -> Opportunity | None:
    stream, known = materials(nodes, messages, events, steps)
    if len(stream) < 2:
        return None
    earlier, covered, watermark, oldest = set(), set(), 0, None
    for report in reports:
        if report.content.get("unavailable"):
            continue
        coverage = report.content.get("coverage") or {}
        if isinstance(coverage, dict) and type(coverage.get("through")) is int:
            watermark = max(watermark, coverage["through"])
            covered.add(coverage.get("key"))
            earlier.update(coverage.get("evidence", []))
        else:
            date = naive_utc(report.created_at)
            oldest = max(date, oldest) if oldest else date
        known.append(report.content.get("overview", ""))
        if isinstance(report.content.get("insight"), dict):
            known.extend(v for v in report.content["insight"].values() if isinstance(v, str))
        known.extend(item.get("description", "") for item in report.content.get("relations", []) if isinstance(item, dict))
    familiar = None
    for a, b in reversed(_postings(stream)):
        if watermark and max(a.seq, b.seq) <= watermark:
            continue
        if oldest and max(a.at, b.at) <= oldest:
            continue
        if a.signature in earlier and b.signature in earlier:
            continue
        if a.node != b.node and frozenset((a.node, b.node)) in linked:
            continue
        kind = _contrast(a, b)
        if not kind or Opportunity(kind, a, b).key in covered:
            continue
        if familiar is None:
            familiar = Familiar((*known, *explanations))
        if not familiar.covered(a, b):
            return Opportunity(kind, a, b, _context(a, b, stream))
    return None
