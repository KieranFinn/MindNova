"""MKL 1。正式卡保留原文，只有明确标注的多规则卡才拆分。题内依据与人的行为分开索引。"""
import re
from dataclasses import dataclass
from uuid import NAMESPACE_URL, uuid5

from domain.analysis import KnowledgeCard
from domain.evidence import content_revision
from domain.message import Message

SCHEMA = 1
RELATIONS = {
    "supports": "提供支持", "contrasts": "对照两个观点", "depends": "以目标知识为前提",
    "example": "补充一个实例", "boundary": "补充成立条件或例外", "shared": "引用同一条知识",
}
_ACTOR = {"source":"手动提取", "accepted":"采纳原句", "edit":"手动修订", "protect":"调整保护", "restore":"恢复旧版"}
_LABEL = re.compile(r"(?m)^[ \t]*(?:[-•*] *)?(规则|原理|方法|定义|观点|假设)\s*([一二三四五六七八九十\d]{1,3})[：:]\s*")
_UNDER = re.compile(r"^(条件|前提|适用|假定|假设|当.{1,150}时|如果|仅当|只有|若|when\b|if\b|assuming\b|given\b)", re.I)
_BOUNDARY = re.compile(r"^(例外|边界|除非|反例|对照|不适用|限制|但|然而|except\b|unless\b|counterexample\b|but\b)", re.I)
_EXAMPLE = re.compile(r"^(实例|例子|示例|例如|比如|举例|如[：:]|example\b|for example\b)", re.I)


@dataclass(frozen=True)
class SourceVersion:
    origin: str
    content_version: int
    seq: int
    language: int = SCHEMA
    revision: str | None = None
    previous: str | None = None


@dataclass(frozen=True)
class Relation:
    source_card: str
    source_unit: str
    source_version: int
    target_card: str
    target_unit: str
    target_version: int
    relation: str
    origin: str = "manual"
    removed: bool = False
    seq: int = 0


@dataclass
class Unit:
    id: str
    card: KnowledgeCard
    content_version: int
    body: str
    presentation: dict
    allowed: bool = True


def classify(text: str) -> tuple[str, list[str], list[str], list[str]]:
    """保留完整原句，不从相关词合成新结论。未明确的条件允许留空。"""
    conditions, boundaries, examples = [], [], []
    for sentence in re.split(r"\n+|(?<=[。！？；])|(?<=\.)\s+", text):
        sentence = sentence.strip().lstrip("-•* ").strip()
        if not sentence or len(sentence) > 320:
            continue
        if _BOUNDARY.search(sentence):
            boundaries.append(sentence)
        elif _UNDER.search(sentence):
            conditions.append(sentence)
        elif _EXAMPLE.search(sentence):
            examples.append(sentence)
    if re.search(r"假设|猜想|待证|可能|尚需验证|hypothesis", text, re.I):
        kind = "待证观点"
    elif re.search(r"定义|是指|称为|means\b|definition", text, re.I):
        kind = "定义"
    elif re.search(r"方法|步骤|先.+再", text):
        kind = "方法"
    elif conditions or re.search(r"规则|原理|取决于|成立|必须|requires\b", text, re.I):
        kind = "规则"
    elif examples:
        kind = "实例"
    elif boundaries:
        kind = "边界与对照"
    else:
        kind = "知识摘录"
    return kind, conditions[:4], boundaries[:4], examples[:4]


def _parts(card: KnowledgeCard, known: bool) -> list[tuple[str, str]]:
    marks = list(_LABEL.finditer(card.content)) if known else []
    labels = [m[1]+m[2] for m in marks]
    if (not 2 <= len(marks) <= 8 or len(set(labels)) != len(labels)
            or card.content[:marks[0].start()].strip()):
        return [(card.id,card.content)]
    result = []
    for i, m in enumerate(marks):
        end = marks[i+1].start() if i+1 < len(marks) else len(card.content)
        if not card.content[m.end():end].strip():
            return [(card.id,card.content)]
        key = str(uuid5(NAMESPACE_URL, f"mindnova/knowledge/{card.id}/{labels[i]}"))
        result.append((key, card.content[m.start():end].strip()))
    return result


def from_card(card: KnowledgeCard, message: Message, source: SourceVersion) -> list[Unit]:
    revision = content_revision(message.content)
    if source.revision and revision != source.revision:
        return []
    known = source.language == SCHEMA
    origin = _ACTOR.get(source.origin, "原有卡片")
    rows = []
    for key, text in _parts(card, known):
        kind, conditions, boundaries, examples = classify(text) if known else ("原文", [], [], [])
        ref = {"nodeId":card.node_id, "messageId":message.id, "sourceRevision":revision,
               "cardId":card.id, "cardVersion":card.version, "verified":source.revision is not None}
        if text in message.content:
            ref["quote"] = text
        change = f"{origin} · 第 {card.version} 版" if known else "暂不支持这版格式，仅显示原文"
        if known and source.previous and source.previous!=card.content:
            change += "，上一版为“" + source.previous[:68] + ("…" if len(source.previous)>68 else "") + "”"
        if known and source.origin=="protect":
            change = "已锁定本卡" if card.locked else "已解除保护"
        if source.revision is None:
            change += "，原始来源版本未记录"
        data = {
            "id":key, "version":card.version, "nodeId":card.node_id, "kind":kind, "claim":text,
            "conditions":conditions, "boundaries":boundaries, "examples":examples, "origin":origin,
            "locked":card.locked or not known, "cardIds":[card.id], "sources":[ref],
            "relations":[], "links":[], "evidenceSeqs":[], "change":change,
        }
        rows.append(Unit(key,card,source.content_version,text,data,known))
    return rows


def pending_idea(kind: str, text: str) -> tuple[str, str]:
    if kind == "new":
        return "CREATE", "原回答有一条可定位的新摘录，等待确认。"
    if kind == "correction":
        return "REFINE", "原文含修订提示，采纳后保留原卡并另列对照。"
    if kind == "conflict":
        return "CONFLICT", "两条表述的否定或条件有差异，请核对适用范围。"
    if kind != "supplement":
        return "CONFLICT", "未知的建议形式，保留原文待核实。"
    _, conditions, boundaries, examples = classify(text)
    if boundaries or conditions:
        return "ADD_BOUNDARY", "这句补充了相近知识的条件或边界。"
    if examples:
        return "ADD_EXAMPLE", "这句为相关知识提供了一个例子。"
    return "EXTEND", "已有相近内容，采纳后以新出处补充，原卡保留。"


def active_edges(records: list[Relation], units: dict[str, Unit], limits: dict[str,int]) -> list[Relation]:
    """分支只读分叉前、当前版本适用的边。明确撤回立即生效，之后重连不能复活旧分支的边。"""
    seen, result = set(), []
    for edge in sorted(records, key=lambda r:-r.seq):
        a, b = units.get(edge.source_unit), units.get(edge.target_unit)
        if not a or not b or not a.allowed or not b.allowed or edge.relation not in RELATIONS:
            continue
        if (edge.source_version != a.content_version or edge.target_version != b.content_version
                or a.card.id != edge.source_card or b.card.id != edge.target_card):
            continue
        signature = (edge.source_unit, edge.target_unit, edge.relation)
        if signature in seen or (not edge.removed and edge.seq > limits.get(a.card.node_id,0)):
            continue
        seen.add(signature)
        if not edge.removed:
            result.append(edge)
    return result


def would_cycle(edges: list[Relation], source: str, target: str) -> bool:
    graph: dict[str,list] = {}
    for edge in edges:
        if edge.relation == "depends":
            graph.setdefault(edge.source_unit,[]).append(edge.target_unit)
    stack, visited = [target], set()
    while stack:
        item = stack.pop()
        if item == source:
            return True
        if item not in visited:
            stack.extend(graph.get(item, ()))
            visited.add(item)
    return False


def fold_links(units: dict[str, Unit], edges: list[Relation]) -> None:
    """仅通过显式关系汇合可见的材料，单独撤回不改写任何卡的内容。"""
    original = {key: {name:list(u.presentation[name]) for name in ("sources","links","evidenceSeqs")}
                for key,u in units.items()}
    for edge in edges:
        a, b = units[edge.source_unit], units[edge.target_unit]
        source, target = a.presentation, b.presentation
        reason = ("采纳原句 · " if edge.origin == "accepted" else "手动关联 · ") + RELATIONS[edge.relation]
        source["relations"].append({"type":edge.relation, "targetId":b.id, "targetVersion":b.card.version,
                                    "reason":reason})
        if edge.relation == "shared":
            for dest, other in ((source,b),(target,a)):
                if other.card.id not in dest["cardIds"]:
                    dest["cardIds"].append(other.card.id)
                for name, values in original[other.id].items():
                    for value in values:
                        if value not in dest[name] and len(dest[name])<24:
                            dest[name].append(value)
        elif edge.relation in ("example","boundary","contrasts"):
            bucket = "examples" if edge.relation == "example" else "boundaries"
            if a.body not in target[bucket] and len(target[bucket])<6:
                target[bucket].append(a.body)
                target["sources"].append(original[a.id]["sources"][0])
