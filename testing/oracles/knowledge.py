"""不依赖产品代码的图示、正式联系和展示视图账本。只从已完成的案例动作建立期望。"""

from copy import deepcopy
from typing import Any

SYMMETRIC = {"similar", "complement", "contradiction", "analogy"}


def normalized(edge: dict) -> dict:
    """对称边按逻辑编号比较，避免两次运行生成的随机编号影响结果。"""
    result = dict(edge)
    if edge["kind"] in SYMMETRIC and edge["fromId"] > edge["toId"]:
        result.update(fromId=edge["toId"], toId=edge["fromId"])
        if "fromCondition" in result:
            result.update(fromCondition=edge["toCondition"], toCondition=edge["fromCondition"])
    return result


def outline(edge: dict) -> dict:
    return {key: edge[key] for key in ("id", "fromId", "toId", "kind", "status", "version")}


def view_content(view: dict, replay: bool = False) -> dict:
    result = deepcopy(view)
    for group in result.get("groups", []):
        group["members"].sort()
    if "roots" in result:
        result["roots"].sort()
    if "primary" in result:
        result["primary"].sort(key=lambda edge: edge["id"])
    if replay:
        # 删除节点引发的被动清理不产生额外回放步骤，最新乐观锁版本在数据库投影逐步核对。
        result.pop("version", None)
    return result


def clean_step(step: dict) -> dict:
    kind, data = step["kind"], step["data"]
    if kind in ("relation_save", "relation_remove"):
        item = normalized(data["relation"])
        owner = item["fromId"] if step["node"] == data["relation"]["fromId"] else "与联系起点不符"
        return {**step, "node": owner, "data": {**data, "relation": item, "affected": [normalized(row) for row in data["affected"]]}}
    if kind in ("group", "view_tree"):
        return {**step, "data": view_content(data)}
    return step


class Knowledge:
    def __init__(self):
        self.edges: dict[str, dict] = {}
        self.ignored: dict[str, dict] = {}
        self.diagrams: dict[str, dict] = {}
        self.views: dict[str, dict[str, dict]] = {}

    def project(self) -> dict[str, Any]:
        return {
            "relations": self.edges, "ignored": self.ignored, "diagrams": self.diagrams,
            "views": {region: {key: view_content(item) for key, item in views.items()} for region, views in self.views.items()},
        }

    def frame(self, region: str) -> dict:
        return {
            "relations": {key: outline(edge) for key, edge in self.edges.items() if edge["region"] == region},
            "diagrams": {key: item["node"] for key, item in self.diagrams.items() if item["region"] == region},
            "views": {key: view_content(item, replay=True) for key, item in self.views.get(region, {}).items()},
        }

    def remove(self, nodes: set[str], lost: set[str] | None = None) -> None:
        """同步清理边及位置。删除上位关系时让下级回到根，不猜新的父节点。"""
        def kept(row):
            return nodes.isdisjoint((row["fromId"], row["toId"]))

        self.edges = {key: item for key, item in self.edges.items() if kept(item)}
        self.ignored = {key: item for key, item in self.ignored.items() if kept(item)}
        self.diagrams = {key: item for key, item in self.diagrams.items() if item["node"] not in nodes}
        for views in self.views.values():
            for data in views.values():
                before = deepcopy(data)
                roots = set(before["roots"]) - nodes
                for edge in before["primary"]:
                    if not nodes.isdisjoint((edge["parent"], edge["child"])) or edge["id"] in (lost or ()):
                        data["primary"].remove(edge)
                        if edge["child"] not in nodes:
                            roots.add(edge["child"])
                            data["pinned"].pop(edge["child"], None)
                data["roots"] = sorted(roots)
                for node in nodes:
                    data["pinned"].pop(node, None)
                data["positions"] = [item for item in before["positions"] if item["nodeId"] not in nodes]
                if nodes:
                    data["groups"] = _trim(before["groups"], nodes)
                if before != data:
                    data["version"] += 1

    def keep(self, key: str, region: str, fields: dict, messages: list[str]) -> tuple[dict, list[dict]]:
        old = self.edges.get(key)
        item = normalized({
            "id": key, "region": region, "kind": fields["kind"], "fromId": fields["fromId"], "toId": fields["toId"],
            "reason": fields["reason"], "status": "active", "version": old["version"] + 1 if old else 1,
            "messages": sorted(messages), "fromCondition": fields.get("fromCondition", ""),
            "toCondition": fields.get("toCondition", ""), "mechanism": fields.get("mechanism", ""), "method": "manual",
        })
        if old and old["kind"] == "hierarchy" and (
            old["fromId"] != item["fromId"] or old["toId"] != item["toId"] or item["kind"] != "hierarchy"
        ):
            self.remove(set(), {key})
        affected = []
        for other in self.edges.values():
            if (other["id"] != key and {item["kind"], other["kind"]} == {"contradiction", "complement"}
                    and other["messages"] == item["messages"]):
                item["status"] = "review"
                if other["status"] == "active":
                    other.update(status="review", version=other["version"] + 1)
                    affected.append(outline(other))
        self.edges[key] = item
        return outline(item), affected

    def remove_edge(self, key: str) -> dict:
        item = self.edges.pop(key)
        self.remove(set(), {key})
        return outline(item)

    def change_view(self, region: str, view: str, changes: dict) -> dict:
        views = self.views.setdefault(region, {})
        item = views.setdefault(view, {
            "view": view, "version": 0, "groups": [], "template": "all", "primary": [], "pinned": {}, "roots": [], "positions": [],
        })
        item.update(changes, version=item["version"] + 1)
        return view_content({key: value for key, value in item.items() if key != "positions"})


def _trim(groups: list[dict], gone: set[str]) -> list[dict]:
    left = [deepcopy(group) for group in groups]
    while True:
        for group in left:
            group["members"] = [key for key in group["members"] if key not in gone]
            for field in ("refs", "reasons"):
                group[field] = {key: value for key, value in group[field].items() if key not in gone}
        collapsed = next((group for group in left if len(group["members"]) < 2), None)
        if not collapsed:
            return left
        left.remove(collapsed)
        for group in left:
            if collapsed["id"] in group["members"]:
                group["members"].remove(collapsed["id"])
                group["members"].extend(collapsed["members"])
