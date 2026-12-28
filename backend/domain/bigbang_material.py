"""从真实问答、独立作答和手动实验提取小份对照材料。只在本次判断里持有原文。"""
import json
import math
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from unicodedata import normalize

from domain.datetime_utils import naive_utc
from domain.evidence import Turn, completed_turns
from domain.figure_blocks import prose
from domain.knowledge_search import extract_keywords
from domain.message import Message, OFFLINE_NOTE
from domain.node import Node
from domain.operation import fingerprint_of
from domain.study import StudyFact

# 动词只描述“用户试图验证什么”。不内置学科、题目或预期答案。
_FRAME = re.compile(
    r"请问|请你|能否|详细|具体|继续|再解释|为什么|为何|如何|怎么|是不是|什么|怎样|会不会|"
    r"对比|相比|改变|增加|减少|变大|变小|变成|不变|固定|保持|是否|如果|假设|一个|这个|那个|"
    r"同样|情况下|时候|条件|结论|原理|结果|问题|原因|关系|不同|影响|区别|哪些|能不能|"
    r"可以|可能|什么情况|反例|举例|验证|实验|分析|解释|理解|需要|帮我|例如|推导|描述|"
    r"\b(?:explain|compare|please|given|same|different|assume|would|does|did|constant|change|"
    r"increases?|decreases?|increase|decrease|keep|but|between|under|if|then|that|when|about)\b",
    re.I,
)
_COMMON = frozenset("你我它他她这那的了就把吗呢吧是又在将对和与但或给只并到被让会还不而为有要能该也才很用是否比地了")
_STOP = frozenset("关于 说明 一种 通过 因为 现在 相关 两种 一定 常见 重要 整个 哪个 实际 导致 这样 区分 对应 适合 方法 这种 过程 其中 which more why where from some any one than".split())
_CODE = re.compile(r"(?ims)^[ \t]{0,3}(?:`{3,}|~{3,}).*?(?:^[ \t]{0,3}(?:`{3,}|~{3,})\s*$|\Z)|<!doctype\s+html\b.*|<html\b.*")
_MECHANISM = re.compile(r"为什么|为何|原理|机制|导致|影响|原因|推导|因果|来自|取决于|如何|\b(?:why|how|cause|mechanism|depends?)\b", re.I)
_CONDITION = re.compile(r"如果|假如|只改|固定|保持|不变|前提|条件|假设|换成|改为|相同|不同|当.{1,35}时|\b(?:if|when|assume|same|given|constant|hold|under)\b", re.I)
_CHECK = re.compile(r"反例|证伪|验证|检验|预测|举例|边界|失效|实验|例外|不成立|矛盾|相反|反而|推翻|核对|\b(?:test|verify|counterexample|contradic\w*|predict|experiment|exception)\b", re.I)
_COMPARE = re.compile(r"对比|相比|区别|差别|比较|相同|相反|反而|同时|迁移|适用|不适用|\b(?:compare|unlike|difference|versus|instead|apply)\b", re.I)
_REVERSE = re.compile(r"反例|反而|失效|推翻|不成立|例外|矛盾|相反|不符合|不一致|\b(?:counterexample|contradic\w*|opposite|exception|instead|disprove)\b", re.I)
_MEASURE = re.compile(r"-?\d+(?:\.\d+)?%?|增加|减少|升高|降低|变大|变小|增大|减小|反转|翻倍|减半|\b(?:increas\w+|decreas\w+|double\w*|half|smaller|larger)\b", re.I)


def excerpt(value: object, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    plain = " ".join(_CODE.sub("〔代码略〕", prose(value[:4096])).split())
    return plain[:limit] + ("…" if len(plain) > limit else "")


def terms(text: str) -> frozenset[str]:
    clean = _FRAME.sub(" ", normalize("NFKC", text[:1200]).casefold())
    return frozenset(t for t in extract_keywords(clean) if (
        2 <= len(t) <= 32 and not t.isdecimal() and t not in _STOP and not _COMMON.intersection(t)
    ))


def _tags(text: str) -> frozenset[str]:
    return frozenset(name for name, pattern in (
        ("mechanism", _MECHANISM), ("condition", _CONDITION), ("test", _CHECK),
        ("compare", _COMPARE), ("counter", _REVERSE), ("measure", _MEASURE),
    ) if pattern.search(text))


@dataclass(frozen=True)
class Moment:
    turn: Turn
    seq: int  # 无真实锚点时为零；不得拿消息的局部 seq 代替
    at: datetime
    action: str
    focus: frozenset[str]
    tags: frozenset[str]
    signature: str
    payload: dict
    source: str = ""
    condition: tuple[str, ...] = ()

    @property
    def node(self) -> str:
        return self.turn.answer.node_id


def conversation(turn: Turn, seq: int) -> Moment | None:
    text = excerpt(turn.question.content, 480)
    focus, tags = terms(text), _tags(text)
    if not tags or not focus:
        return None
    numbers = sorted(set(_MEASURE.findall(normalize("NFKC", text))))
    key = fingerprint_of({"terms": sorted(focus), "numbers": numbers, "counter": "counter" in tags})
    return Moment(turn, seq, naive_utc(turn.answer.created_at), "chat", focus, tags, key, {})


def _practice(turn: Turn, item: StudyFact) -> Moment | None:
    info = item.evidence
    # 重新看解答、受提示后答对和错题重做均保留在回放中，不充作独立验证。
    if info.get("assistance") != "none":
        return None
    choice, correct, options = (info.get(key) for key in ("choice", "correct", "options"))
    if not isinstance(options, list) or not all(
        type(i) is int and 0 <= i < len(options) and isinstance(options[i], str) for i in (choice, correct)
    ):
        return None
    question, concept = excerpt(info.get("prompt"), 350), excerpt(info.get("concept"), 56)
    if not question or not concept:
        return None
    payload = {
        "题干": question, "概念": concept, "所选": excerpt(options[choice], 150),
        "题设答案": excerpt(options[correct], 150), "当时的解析": excerpt(info.get("answerWhy"), 180),
    }
    key = fingerprint_of({"stem": "".join(normalize("NFKC", question).casefold().split())})
    return Moment(turn, item.seq, naive_utc(item.at), "practice", terms(concept), _tags(question), key,
                  payload, item.subject_id, ("matched" if choice == correct else "different",))


def _numbers(raw: object) -> dict[str, int | float]:
    if not isinstance(raw, dict):
        return {}
    return {name: value for name, value in list(raw.items())[:20]
            if isinstance(name, str) and 0 < len(name) <= 64 and type(value) in (int, float)
            and -1e100 < value < 1e100 and math.isfinite(value)}


def _readings(raw: object) -> dict[str, int | float]:
    if not isinstance(raw, list):
        return _numbers(raw)
    records = {}
    for row in raw[:10]:
        if isinstance(row, dict) and (label := excerpt(row.get("label"), 36)):
            unit = excerpt(row.get("unit"), 20)
            records[f"{label} ({unit})" if unit else label] = row.get("value")
    return _numbers(records)


def _experiment(turn: Turn, item: StudyFact) -> Moment | None:
    info = item.evidence
    start, end = _numbers(info.get("baseline")), _numbers(info.get("params"))
    controls = tuple(sorted(k for k, val in end.items() if k in start and start[k] != val))
    if not controls:
        return None
    title = excerpt(info.get("title"), 80)
    payload: dict = {"实验": title, "初值": start, "调整后": end, "变化量名称": list(controls)}
    if before := _readings(info.get("baselineOutputs")):
        payload["同一模拟时刻的初值读数"] = before
    if output := _readings(info.get("outputs")):
        payload["记录的输出"] = output
    if (clock := _numbers(info.get("state")).get("time")) is not None:
        payload["模拟时刻"] = clock
    key = fingerprint_of({"实验": title, "对照": end})
    # 内容结构相同而修订号变化，仍可比较同一组参数。
    frame = f"{item.subject_id}:{info.get('framework') or info.get('figureVersion', item.version)}"
    return Moment(turn, item.seq, naive_utc(item.at), "experiment",
                  terms(title + " " + turn.question.content[:220]), _tags(title), key, payload, frame, controls)


def materials(nodes: list[Node], messages: list[Message], events: list[StudyFact], steps: dict[str, int]
              ) -> tuple[list[Moment], list[str]]:
    active = {n.id: n for n in nodes if not n.virtual}
    groups = defaultdict(list)
    for msg in messages:
        if msg.node_id in active:
            groups[msg.node_id].append(msg)
    pairs, known, stream = {}, [], []
    for node_id, group in groups.items():
        for turn in completed_turns(group)[0]:
            # 按有界窗口取样后，旧记录的相邻行未必原本相邻。
            if not turn.question.request_id and turn.answer.seq != turn.question.seq + 1:
                continue
            if OFFLINE_NOTE[:15] in turn.answer.content:
                continue
            pairs[turn.answer.id] = turn
            known.append(excerpt(turn.answer.content, 750))
            seq = steps.get(turn.answer.id, 0)
            if row := conversation(turn, seq):
                stream.append(row)
    for item in events:
        turn = pairs.get(item.message_id)
        if (not turn or turn.answer.node_id != item.node_id or item.actor != "user" or item.mode != "live"
                or item.schema_version != 1 or item.seq <= (active[item.node_id].adoption_version or 0)):
            continue
        if item.kind == "practice.answered":
            known.extend(excerpt(item.evidence.get(k), 280) for k in ("explanation", "answerWhy"))
            row = _practice(turn, item)
        elif item.kind == "figure.experiment":
            row = _experiment(turn, item)
        else:
            continue
        if row:
            stream.append(row)
    stream.sort(key=lambda x: (x.at, x.seq, x.turn.id))
    # 一次动作的多份投影、复制的问题或滑回相同的实验输入只作一份证据。
    distinct = {}
    for row in stream:
        distinct.setdefault(row.signature, row)
    return list(distinct.values()), known


def reading(moment: Moment, aliases: dict[str, str], node: Node) -> dict:
    """完整预览和实际发给模型的条目共用同一份结构；不携带任何本机对象编号。"""
    turn = moment.turn
    data = {
        "所在思路": node.title, "问题": excerpt(turn.question.content, 380), "回答节选": excerpt(turn.answer.content, 740),
        "问题编号": aliases[turn.question.id], "回答编号": aliases[turn.answer.id],
    }
    if moment.payload:
        data["这次作答" if moment.action == "practice" else "这次实验"] = moment.payload
    return data


def packed(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
