"""独立的小账本：照着设计文档的规则，自己算一遍每个动作之后应该是什么样。

不引用应用的任何代码。应用写错了，这里不会跟着错；两边对得上，才算真的对。
里面全是逻辑名字（node.b），没有这一次的真实编号。
"""

import copy
from typing import Any

from testing.oracles.compare import NONEMPTY, Say
from testing.oracles.knowledge import Knowledge
from testing.oracles.receipt import expected as expected_audit

CAPSULES = "capsules"
CAPSULE_LIMIT = 20
# 应用默认的上下文上限
LIMIT = 16000


class World:
    def __init__(self) -> None:
        self.regions: dict[str, dict[str, Any]] = {}
        self.nodes: dict[str, dict[str, Any]] = {}
        self.messages: dict[str, list[dict[str, Any]]] = {}
        self.cards: dict[str, dict[str, Any]] = {}
        self.reports: dict[str, dict[str, Any]] = {}
        self.layout: dict[str, list[float]] = {}
        self.merges: dict[str, dict[str, Any]] = {}
        self.queue: list[str] = []
        # 花过的每一笔：做什么、哪个区域、最后怎样
        self.paid: list[list[str]] = []
        self.steps: list[dict[str, Any]] = []
        self.frames: dict[str, list[dict[str, Any]]] = {}
        self.knowledge = Knowledge()

    # ── 区域 ──

    def start(self, region: str, root: str, name: str) -> None:
        self.regions[region] = {"name": name, "root": root}
        self._node(root, region, name)
        self._step(region, "start", root, title=name, name=name)

    def rename_region(self, region: str, name: str) -> None:
        before, self.regions[region]["name"] = self.regions[region]["name"], name
        self._step(region, "rename_region", None, before=before, name=name)

    def delete_region(self, region: str) -> None:
        self._erase([node for node, item in self.nodes.items() if item["region"] == region])
        self.reports = {key: item for key, item in self.reports.items() if item["region"] != region}
        self.merges = {key: item for key, item in self.merges.items() if item["region"] != region}
        self.paid = [item for item in self.paid if item[1] != region]
        self.steps = [step for step in self.steps if step["region"] != region]
        self.frames.pop(region, None)
        self.knowledge.views.pop(region, None)
        del self.regions[region]

    # ── 节点 ──

    def add_root(self, region: str, node: str, title: str) -> None:
        self._node(node, region, title)
        self._stale(region)
        self._step(region, "root", node, title=title)

    def branch(self, parent: str, node: str, title: str, through: str | None) -> None:
        region = self.nodes[parent]["region"]
        self._node(node, region, title, parent=parent, fork=through, sources=[[parent, "branch", through]])
        self._step(region, "branch", node, title=title, parent=parent, fork=through)

    def extend(self, parent: str, node: str, title: str, through: str, reference: str) -> None:
        region = self.nodes[parent]["region"]
        self._node(node, region, title, parent=parent, fork=through, sources=[[parent, "branch", through], [reference, "related", None]])
        self._step(region, "extend", node, title=title, parent=parent, fork=through, reference=reference)

    def rename(self, node: str, title: str) -> None:
        before, self.nodes[node]["title"] = self.nodes[node]["title"], title
        self._step(self.nodes[node]["region"], "rename", node, before=before, title=title)

    def subtree(self, node: str) -> list[str]:
        found = [node]
        for item in found:
            found += [key for key, other in self.nodes.items() if other["parent"] == item]
        return found

    def delete(self, node: str) -> None:
        region, title, gone = self.nodes[node]["region"], self.nodes[node]["title"], self.subtree(node)
        others = [key for key, item in self.nodes.items() if item["region"] == region and not item["parent"] and key != node]
        if self.regions[region]["root"] == node:
            self.regions[region]["root"] = Say(f"另一个起点 {others}", lambda value: value in others)
        self._erase(gone)
        self._stale(region)
        self._step(region, "delete", node, title=title, nodes=sorted(gone))

    def abstract(self, region: str, parent: str, title: str, reason: Any, siblings: list[tuple[str, str, Any]]) -> None:
        roots = [key for key, item in self.nodes.items() if item["region"] == region and not item["parent"]]
        for root in roots:
            for node in self.subtree(root):
                self.nodes[node]["depth"] += 1
        self._node(parent, region, title, lifted=True)
        for root in roots:
            self.nodes[root]["parent"] = parent
            self.nodes[root]["sources"].append([parent, "lift", None])
        for node, name, question in siblings:
            self._node(node, region, name, parent=parent, virtual=True, asks=question, sources=[[parent, "lift", None]])
        self.regions[region]["root"] = parent
        self._stale(region)
        self._step(
            region, "abstract", parent, title=title, reason=reason, children=sorted(roots),
            suggestions=[{"id": node, "title": name} for node, name, _ in siblings],
        )

    def confirm(self, node: str) -> None:
        self.nodes[node].update(virtual=False, asks=None)
        self._stale(self.nodes[node]["region"])
        self._step(self.nodes[node]["region"], "confirm", node, title=self.nodes[node]["title"])

    # ── 对话 ──

    def ask(self, node: str, request: str, question: str, answer: str | None, text: str, status: str, reply: Any = None) -> None:
        """status 是这一轮的结果。同一个请求再来一次是重试：问题还是那一条，回答换成新的。"""
        said = self.messages.setdefault(node, [])
        asked = next((item for item in said if item["id"] == question), None)
        if asked is None:
            said.append({"id": question, "seq": len(said) + 1, "role": "user", "status": "completed", "request": request, "text": text, "receipt": None})
            if self.nodes[node]["region"] != CAPSULES:
                self._step(self.nodes[node]["region"], "sent", node, question=question)
        asked = asked or said[-1]
        before = [item for item in said if item["seq"] < asked["seq"]]
        # 首字前断线的记录留在提问上。成功重试后应清掉旧回执。
        asked["receipt"] = None if answer else self._receipt(node, before, "unknown")
        if answer:
            done = status == "completed"
            entry = {
                "id": answer, "role": "assistant", "status": status, "request": request,
                "text": reply if reply is not None else Say(f"含有「{text[:20]}」", lambda value: bool(value) and (text in value or not done)),
                "receipt": self._receipt(node, before, "completed" if done else "partial"),
            }
            old = next((item for item in said if item["id"] == answer), None)
            if old:
                old.update(entry)
            else:
                said.append({**entry, "seq": len(said) + 1})
        if self.nodes[node]["region"] == CAPSULES:
            self.queue = [node, *(item for item in self.queue if item != node)]
        else:
            self._step(self.nodes[node]["region"], "ask", node, question=question, answer=answer, status=status)

    def visible(self, node: str) -> list[tuple[str, int]]:
        """看得到哪些来处，各到第几句。只有写明截止位置的线才带得过来。"""
        reach: dict[str, int] = {}
        order: list[str] = []

        def climb(current: str) -> None:
            for source, _, through in self.nodes[current]["sources"]:
                if through:
                    climb(source)
                    last = next(item["seq"] for item in self.messages[source] if item["id"] == through)
                    reach[source] = max(reach.get(source, 0), last)
            if current not in order:
                order.append(current)

        climb(node)
        return [(item, reach[item]) for item in order if item != node]

    def openings(self, node: str) -> list[str]:
        """这条路上由融合长出来的节点，各带一段摘要。"""
        path = [*(item for item, _ in self.visible(node)), node]
        return [merge for item in path if (merge := self.nodes[item]["mergeId"])]

    def _receipt(self, node: str, before: list[dict[str, Any]], status: str) -> dict[str, Any]:
        path = [(source, [m for m in self.messages.get(source, []) if m["seq"] <= last]) for source, last in self.visible(node)]
        turns, openings = [], []
        for source, messages in [*path, (node, before)]:
            if merge := self.nodes[source]["mergeId"]:
                openings.append((source, merge))
            questions = {m["request"]: m for m in messages if m["role"] == "user"}
            turns.extend((source, questions[m["request"]], m) for m in messages if m["role"] == "assistant" and m["status"] == "completed")
        own = sum(source == node for source, _, _ in turns) * 2
        sent = status != "unknown"
        return {
            "own_messages": own if sent else 0, "inherited_messages": len(turns) * 2 - own if sent else 0,
            "summarized_nodes": [], "knowledge_ids": [], "merge_ids": self.openings(node) if sent else [],
            "audit": expected_audit(turns, openings, status),
            # 具体多少，由 context.check 拿真正发出去的内容去对
            "used": Say("大于零", lambda value: type(value) is int and value > 0) if sent else None,
            "limit": LIMIT if sent else None, "shortened": [],
        }

    def pay(self, action: str, region: str, state: str = "committed") -> None:
        self.paid.append([action, region, state])

    def record_knowledge(self, region: str, action: str, node: str | None = None, **data: Any) -> None:
        """保留、图示和选择视图也有一次性编号。仅改变忽略偏好时不追加演化。"""
        self.pay(action, region)
        if action not in ("relation_dismiss", "relation_restore"):
            self._step(region, action, node, **data)

    # ── 知识、报告、位置 ──

    def know(self, node: str, source: str, cards: list[str]) -> None:
        if cards:
            for card in cards:
                self.cards[card] = {"region": self.nodes[node]["region"], "node": node, "source": source}
            self._step(self.nodes[node]["region"], "knowledge", node, cards=cards)

    def forget(self, card: str) -> None:
        gone = self.cards.pop(card)
        self._step(gone["region"], "forget", gone["node"], cards=[card])

    def report(self, region: str, report: str) -> None:
        self.reports[report] = {"region": region, "stale": False}
        self._step(region, "report", None, report=report)

    def move(self, region: str, places: dict[str, Any]) -> None:
        for node, place in places.items():
            self.layout[f"{region}/{node}"] = place
        self._step(region, "move", None, positions=[{"nodeId": node, "x": place[0], "y": place[1]} for node, place in places.items()])

    def place(self, node: str, to: str) -> None:
        if self.nodes[node]["placement"] != to:
            self.nodes[node]["placement"] = to
            self._step(self.nodes[node]["region"], "placement", node, to=to)

    def tidy(self, region: str) -> None:
        kept = {key: place for key, place in self.layout.items() if not key.startswith(f"{region}/")}
        if len(kept) < len(self.layout):
            self.layout = kept
            self._step(region, "tidy", None)

    # ── 灵感胶囊 ──

    def capsule(self, node: str, title: str) -> None:
        self._node(node, CAPSULES, title)
        self.queue.insert(0, node)
        gone, self.queue = self.queue[CAPSULE_LIMIT:], self.queue[:CAPSULE_LIMIT]
        self._erase(gone)

    def drop_capsule(self, node: str) -> None:
        self.queue.remove(node)
        self._erase([node])

    def withdraw(self, node: str, version: int) -> None:
        """沿用编号、消息和标题，独立维护原区域的入口、位置和演化记录。"""
        item = self.nodes[node]
        region = item["region"]
        peers = [key for key, value in self.nodes.items() if value["region"] == region and key != node and not value["parent"]]
        if not peers or item["parent"] or item["lockedBy"] or item["sources"] or len(self.queue) >= CAPSULE_LIMIT:
            raise ValueError("不符合撤回条件")
        if self.regions[region]["root"] == node:
            self.regions[region]["root"] = peers[0]
        root = self.regions[region]["root"]
        self.layout.pop(f"{region}/{node}", None)
        self.knowledge.remove({node})
        item.update(region=CAPSULES, placement="main")
        self.queue.insert(0, node)
        self._stale(region)
        self._step(region, "capsule_return", node, title=item["title"], nodes=[node], regionId=region,
                   rootNodeId=root, adoptionVersion=version)

    def adopt(self, node: str, region: str, place: list[Any] | None) -> None:
        self.queue.remove(node)
        self.nodes[node]["region"] = region
        if place:
            self.layout[f"{region}/{node}"] = place
        asked = []
        for item in self.messages.get(node, []):
            if item["role"] == "user":
                reply = next((m for m in self.messages[node] if m["role"] == "assistant" and m["request"] == item["request"]), None)
                asked.append({"question": item["id"], "answer": reply and reply["id"], "status": reply["status"] if reply else "interrupted"})
        self._stale(region)
        self._step(
            region, "capsule", node, title=self.nodes[node]["title"], asked=asked,
            placement=self.nodes[node]["placement"], sealedCount=len(self.messages.get(node, [])),
            position={"nodeId": node, "x": place[0], "y": place[1]} if place else None,
        )

    # ── 融合 ──

    def merge(self, merge: str, node: str, title: Any, sources: list[str]) -> None:
        region = self.nodes[sources[0]]["region"]
        self._node(node, region, title, mergeId=merge, sources=[[source, "merge", None] for source in sources])
        for source in sources:
            self.nodes[source]["lockedBy"] = merge
        self.merges[merge] = {"region": region, "result": node, "sources": sources}
        self._stale(region)
        self._step(region, "merge", node, title=title, merge=merge, sources=sources)

    def dissolve(self, merge: str) -> None:
        item = self.merges[merge]
        for source in item["sources"]:
            if source in self.nodes:
                self.nodes[source]["lockedBy"] = None
        self._step(item["region"], "dissolve", item["result"], merge=merge, sources=item["sources"])

    # ── 对照用的样子 ──

    def project(self) -> dict[str, Any]:
        return {
            "regions": self.regions,
            "nodes": {key: {**item, "sources": sorted(item["sources"], key=str)} for key, item in self.nodes.items()},
            "messages": {key: item for key, item in self.messages.items() if item}, "cards": self.cards, "reports": self.reports,
            "layout": self.layout, "generating": [], "paid": self.paid,
            **self.knowledge.project(),
        }

    def graph(self, region: str) -> dict[str, Any]:
        """这个区域的图谱现在该是什么样，用来和回放的每一帧对照。"""
        return {
            key: {
                "title": item["title"], "parentId": item["parent"], "virtual": item["virtual"], "lockedBy": item["lockedBy"], "placement": item["placement"],
                "rounds": sum(m["role"] == "assistant" and m["status"] == "completed" for m in self.messages.get(key, [])),
                "knowledgeCount": sum(card["node"] == key for card in self.cards.values()), "sources": sorted(item["sources"], key=str),
            }
            for key, item in self.nodes.items() if item["region"] == region
        }

    def _node(self, node: str, region: str, title: Any, parent: str | None = None, **more: Any) -> None:
        self.nodes[node] = {
            "region": region, "title": title, "parent": parent, "fork": None, "depth": self.nodes[parent]["depth"] + 1 if parent else 0,
            "virtual": False, "asks": None, "lifted": False, "sources": [], "lockedBy": None, "mergeId": None, "placement": "main", **more,
        }

    def _erase(self, gone: list[str]) -> None:
        self.knowledge.remove(set(gone))
        self.nodes = {key: item for key, item in self.nodes.items() if key not in gone}
        self.messages = {key: item for key, item in self.messages.items() if key not in gone}
        self.cards = {key: item for key, item in self.cards.items() if item["node"] not in gone}
        self.layout = {key: place for key, place in self.layout.items() if key.split("/")[1] not in gone}
        for item in self.nodes.values():
            item["sources"] = [line for line in item["sources"] if line[0] not in gone]

    def _stale(self, region: str) -> None:
        for item in self.reports.values():
            if item["region"] == region:
                item["stale"] = True

    def _step(self, region: str, kind: str, node: str | None, **data: Any) -> None:
        self.steps.append({"region": region, "kind": kind, "node": node, "data": data, "inferred": False})
        self.frames.setdefault(region, []).append({"kind": kind, "nodes": copy.deepcopy(self.graph(region)), **self.knowledge.frame(region)})


__all__ = ["CAPSULES", "NONEMPTY", "World"]
