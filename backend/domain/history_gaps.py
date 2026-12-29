"""补上没记到的步骤：把记录走一遍，和现在的内容对照，差的就按时间和关系推算出来。

两种情况会差：这个区域比演化记录还早；或者中间用没有这个功能的旧版本改过。
"""

from dataclasses import dataclass, field
from datetime import datetime, timedelta

from domain.analysis import BigBangReport, KnowledgeCard, LayoutPosition
from domain.history import MessageOutline, Step, StepKind, asked_data, positions_data, rounds_of
from domain.node import Node
from domain.graph_view import GraphView
from domain.view_history import replay_view, missing_views
from domain.region import Region

# 抽象时建议的方向和新起点一起保存，前后只差几毫秒；之后才加的节点不会这么近
TOGETHER = timedelta(seconds=1)


@dataclass(frozen=True)
class RegionNow:
    region: Region
    nodes: list[Node]
    messages: list[MessageOutline]
    cards: list[KnowledgeCard]
    reports: list[BigBangReport]
    positions: list[LayoutPosition]
    views: list[GraphView] = field(default_factory=list)
    relations: list[dict[str, object]] = field(default_factory=list)
    diagrams: list[tuple[str, str, str, datetime]] = field(default_factory=list)


@dataclass
class _Known:
    name: str | None = None
    titles: dict[str, str] = field(default_factory=dict)
    virtual: set[str] = field(default_factory=set)
    asked: dict[str, str] = field(default_factory=dict)
    cards: dict[str, str] = field(default_factory=dict)
    reports: set[str] = field(default_factory=set)
    diagrams: set[str] = field(default_factory=set)
    positions: dict[str, tuple[float, float]] = field(default_factory=dict)
    # 放在独立区的节点
    aside: set[str] = field(default_factory=set)
    # 还没消解的融合：编号对应它的结果和来源
    merges: dict[str, tuple[str, list[str]]] = field(default_factory=dict)
    relations: dict[str, dict[str, object]] = field(default_factory=dict)

    views: dict[str, GraphView] = field(default_factory=dict)

    def apply(self, step: Step) -> None:
        replay_view(self.views, step)
        data, node = step.data, step.node_id or ""
        if step.kind in ("start", "root", "capsule", "branch", "abstract", "merge", "extend", "rename"):
            self.titles[node] = data["title"]
        if step.kind in ("start", "rename_region"):
            self.name = data["name"]
        if step.kind in ("placement", "reparent") and "point" in data:
            if (point := data["point"]) is not None:
                self.positions[node] = (point["x"], point["y"])
            else:
                self.positions.pop(node, None)
        if step.kind == "root" and data.get("splitFrom"):
            self.aside.add(node)
        if step.kind == "abstract":
            for item in data["suggestions"]:
                self.titles[item["id"]] = item["title"]
                self.virtual.add(item["id"])
        elif step.kind == "merge":
            self.merges[data["merge"]] = (node, data["sources"])
        elif step.kind in ("relation_save", "relation_remove"):
            edge = data["relation"]
            if step.kind == "relation_save":
                self.relations[edge["id"]] = edge
            else:
                self.relations.pop(edge["id"], None)
            self.relations.update({item["id"]: item for item in data.get("affected", [])})
        elif step.kind == "dissolve":
            self.merges.pop(data["merge"], None)
        elif step.kind == "capsule":
            if data.get("placement") == "independent":
                self.aside.add(node)
            self.asked.update({item["question"]: item["status"] for item in data["asked"]})
            if place := data["position"]:
                self.positions[node] = (place["x"], place["y"])
        elif step.kind == "confirm":
            self.virtual.discard(node)
        elif step.kind == "ask":
            self.asked[data["question"]] = data["status"]
        elif step.kind == "knowledge":
            self.cards.update(dict.fromkeys(data["cards"], node))
        elif step.kind == "forget":
            for card in data["cards"]:
                self.cards.pop(card, None)
        elif step.kind == "report":
            self.reports.add(data["report"])
        elif step.kind == "diagram":
            self.diagrams.add(data["diagram"])
        elif step.kind == "move":
            self.positions.update({item["nodeId"]: (item["x"], item["y"]) for item in data["positions"]})
        elif step.kind == "tidy":
            self.positions.clear()
        elif step.kind == "placement":
            (self.aside.add if data["to"] == "independent" else self.aside.discard)(node)
        elif step.kind in ("delete", "capsule_return"):
            for key in data["nodes"]:
                self.titles.pop(key, None)
                self.virtual.discard(key)
                self.aside.discard(key)
                self.positions.pop(key, None)
            self.cards = {card: owner for card, owner in self.cards.items() if owner not in data["nodes"]}
            self.relations = {
                key: edge for key, edge in self.relations.items()
                if edge["fromId"] not in data["nodes"] and edge["toId"] not in data["nodes"]
            }


def missing_steps(now: RegionNow, steps: list[Step]) -> list[Step]:
    known = _Known()
    for step in steps:
        known.apply(step)
    births = _births(now, known)
    found = [*births, *_answers(now, known, births), *_findings(now, known)]
    found.sort(key=lambda step: step.at)
    for step in found:
        known.apply(step)
    # 下面这些只看得出改过，看不出什么时候改的，都放在最后
    times = [step.at for step in [*steps, *found]] or [now.region.created_at]
    changed = _changes(now, known, max(times))
    for item in changed:
        replay_view(known.views, item)
    return [*found, *changed, *missing_views(now.views, known.views, max(times))]


def _step(now: RegionNow, kind: StepKind, at: datetime, node_id: str | None = None, **data: object) -> Step:
    return Step(now.region.id, kind, at, node_id, data, inferred=True)


def _births(now: RegionNow, known: _Known) -> list[Step]:
    by_id = {node.id: node for node in now.nodes}

    def lifted_by(node: Node) -> Node | None:
        """抽象主题直接归拢的节点。从它的回答里分出去的不算。"""
        parent = by_id.get(node.parent_id or "")
        plain = not node.fork_message_id and not node.legacy_unanchored
        return parent if parent and parent.abstraction_reason and plain else None

    # 归在抽象主题下面的，要么原本就是起点（更早），要么是同时建议的方向
    former = {node.id for node in now.nodes if (top := lifted_by(node)) and node.created_at < top.created_at}
    times: dict[str, datetime] = {}
    for node in sorted(now.nodes, key=lambda node: node.depth):
        # 旧数据里偶尔有子节点比父节点早的，回放时总得先有父节点
        above = None if node.id in former else times.get(node.parent_id or "")
        times[node.id] = max(node.created_at, above) if above else node.created_at
    ordered = [node for node in sorted(now.nodes, key=lambda node: (times[node.id], node.depth))
               if node.id not in known.titles]

    opening = None
    if known.name is None:
        opening = next((node.id for node in ordered if not node.parent_id or node.id in former), None)
    lifts = {node.id for node in ordered if node.abstraction_reason and node.id != opening}
    suggested = {node.id for node in ordered if (top := lifted_by(node)) and top.id in lifts
                 and node.id not in former and node.created_at - top.created_at < TOGETHER}

    found: list[Step] = []
    for node in ordered:
        if node.id in suggested:
            continue
        at = times[node.id]
        if node.id == opening:
            started = min(now.region.created_at, at)
            found.append(_step(now, "start", started, node.id, title=node.title, name=now.region.name))
        elif node.id in lifts:
            found.append(_step(
                now, "abstract", at, node.id, title=node.title, reason=node.abstraction_reason,
                children=[item.id for item in now.nodes if item.id in former and item.parent_id == node.id],
                suggestions=[{"id": item.id, "title": item.title} for item in ordered
                             if item.id in suggested and item.parent_id == node.id],
            ))
        elif node.merge_id:
            sources = [link.source_id for link in node.sources if link.kind == "merge"]
            found.append(_step(now, "merge", at, node.id, title=node.title, merge=node.merge_id, sources=sources))
        elif node.parent_id and node.id not in former:
            born = {"title": node.title, "parent": node.parent_id, "fork": node.fork_message_id}
            reference = next((link.source_id for link in node.sources if link.kind == "related"), None)
            found.append(
                _step(now, "extend", at, node.id, **born, reference=reference) if reference
                else _step(now, "branch", at, node.id, **born)
            )
        else:
            found.append(_step(now, "root", at, node.id, title=node.title))
    return found


def _answers(now: RegionNow, known: _Known, births: list[Step]) -> list[Step]:
    found: list[Step] = []
    first: dict[str, datetime] = {}
    joined = {node.id: node.created_at for node in now.nodes}
    for question, answer in rounds_of(now.messages):
        asked = asked_data(question, answer)
        # 灵感胶囊里的对话比它放进区域还早，回放时总得先有节点
        at = max((answer or question).created_at, joined[question.node_id])
        if asked["status"] == "completed":
            first.setdefault(question.node_id, at)
        if known.asked.get(question.id) not in (asked["status"], "completed"):
            found.append(_step(now, "ask", at, question.node_id, **asked))
    waiting = known.virtual | {item["id"] for step in births for item in step.data.get("suggestions", [])}
    for node in now.nodes:
        # 确认的时间没有记下来，最早也要等到第一轮回答之后
        if node.id in waiting and not node.virtual:
            found.append(_step(now, "confirm", first.get(node.id, node.created_at), node.id, title=node.title))
    return found


def _findings(now: RegionNow, known: _Known) -> list[Step]:
    groups: dict[str, list[KnowledgeCard]] = {}
    for card in now.cards:
        if card.id not in known.cards:
            groups.setdefault(card.source_message_id, []).append(card)
    return [
        *(_step(now, "knowledge", cards[0].created_at, cards[0].node_id, cards=[card.id for card in cards])
          for cards in groups.values()),
        *(_step(now, "report", report.created_at, report=report.id)
          for report in now.reports if report.id not in known.reports),
        *(_step(now, "diagram", at, node, diagram=key, template=kind)
          for key, node, kind, at in now.diagrams if key not in known.diagrams),
    ]


def _changes(now: RegionNow, known: _Known, at: datetime) -> list[Step]:
    found: list[Step] = []
    present = {node.id for node in now.nodes}
    gone = [key for key in known.titles if key not in present]
    if gone:
        found.append(_step(now, "delete", at, gone[0], title=known.titles[gone[0]], nodes=gone))
    held = {node.locked_by for node in now.nodes}
    current = {edge["id"]: edge for edge in now.relations}
    for edge_id, edge in known.relations.items():
        if edge_id not in current and edge["fromId"] in present and edge["toId"] in present:
            found.append(_step(now, "relation_remove", at, str(edge["fromId"]), relation=edge, affected=[]))
    for edge in now.relations:
        if known.relations.get(str(edge["id"])) != edge:
            found.append(_step(now, "relation_save", at, str(edge["fromId"]), relation=edge, affected=[]))
    found += [_step(now, "dissolve", at, result, merge=merge, sources=sources)
              for merge, (result, sources) in known.merges.items() if merge not in held and result in present]
    forgotten: dict[str, list[str]] = {}
    for card, owner in known.cards.items():
        if owner in present and card not in {item.id for item in now.cards}:
            forgotten.setdefault(owner, []).append(card)
    found += [_step(now, "forget", at, owner, cards=cards) for owner, cards in forgotten.items()]
    for node in now.nodes:
        before = known.titles.get(node.id)
        if before is not None and before != node.title:
            found.append(_step(now, "rename", at, node.id, before=before, title=node.title))
    aside = {node.id for node in now.nodes if node.placement == "independent"}
    found += [_step(now, "placement", at, key, to="independent" if key in aside else "main")
              for key in sorted(aside ^ (known.aside & present))]
    if known.name is not None and known.name != now.region.name:
        found.append(_step(now, "rename_region", at, before=known.name, name=now.region.name))
    saved = {item.node_id: (item.x, item.y) for item in now.positions if item.node_id in present}
    kept = {key: value for key, value in known.positions.items() if key in present}
    if kept.keys() - saved.keys():
        found.append(_step(now, "tidy", at))
        kept = {}
    moved = {key: value for key, value in saved.items() if kept.get(key) != value}
    if moved:
        found.append(_step(now, "move", at, **positions_data(moved)))
    return found
