"""只读观察新表，验证真实消息、端点、原文范围和版本。绝不从读取到的结果反填期望。"""

import hashlib
import json
from collections import defaultdict
from typing import Any

from testing.oracles.knowledge import SYMMETRIC, normalized, view_content
from testing.runner.bindings import Bindings


def project_knowledge(tables: dict, names: Bindings) -> dict[str, Any]:
    name = names.named
    proof = defaultdict(list)
    for row in tables.get("relation_evidence", []):
        proof[row["relation_id"]].append(name(row["message_id"]))
    edges, ignored, diagrams, views = {}, {}, {}, {}
    for row in tables.get("semantic_relations", []):
        key = name(row["id"])
        edges[key] = normalized({
            "id": key, "region": name(row["region_id"]), "fromId": name(row["from_id"]), "toId": name(row["to_id"]),
            "reason": row["reason"], "kind": row["kind"], "method": row["method"], "status": row["status"], "version": row["version"],
            "fromCondition": row["from_condition"], "toCondition": row["to_condition"], "mechanism": row["mechanism"],
            "messages": sorted(proof[row["id"]]),
        })
    for row in tables.get("relation_dismissals", []):
        a, b = sorted(name([row["from_id"], row["to_id"]]))
        ignored[name(row["id"])] = {
            "region": name(row["region_id"]), "fromId": a, "toId": b,
            "messages": sorted(name(item["message_id"]) for item in json.loads(row["refs"])),
        }
    for row in tables.get("diagrams", []):
        diagrams[name(row["id"])] = {
            "node": name(row["node_id"]), "region": name(row["region_id"]), "type": row["template"],
            "messages": [name(item["message_id"]) for item in json.loads(row["source_refs"])],
            "spec": json.loads(row["spec"]),
        }
    positions = defaultdict(list)
    for place in tables.get("graph_positions", []):
        positions[place["region_id"], place["view"]].append({"nodeId": name(place["node_id"]), "x": place["x"], "y": place["y"]})
    for row in tables.get("graph_views", []):
        region, view = row["region_id"], row["view"]
        data = view_content(name(json.loads(row["content"])))
        data["positions"] = sorted(positions[region, view], key=lambda p: p["nodeId"])
        views.setdefault(name(region), {})[view] = data
    return {"relations": edges, "ignored": ignored, "diagrams": diagrams, "views": views}


def replay_knowledge(frame: dict, names: Bindings) -> dict:
    return {
        "relations": {names.named(key): normalized(names.named(edge)) for key, edge in frame["relations"].items()},
        "diagrams": names.named(frame["diagrams"]),
        "views": {key: view_content(names.named(view), replay=True) for key, view in frame["views"].items()},
    }


def inspect_knowledge(tables: dict) -> list[str]:
    nodes = {item["id"]: item["region_id"] for item in tables.get("nodes", [])}
    said = {item["id"]: item for item in tables.get("messages", [])}
    edges = {item["id"]: item for item in tables.get("semantic_relations", [])}
    views = {(row["region_id"], row["view"]) for row in tables.get("graph_views", [])}
    found = []

    def valid(ref, node, whole=False):
        message = said.get(ref.get("message_id"))
        if not message or message["node_id"] != node or message["status"] != "completed":
            return False
        if ref.get("node_id", node) != node:
            return False
        text = message["content"]
        start, end = ref.get("start"), ref.get("end")
        if not isinstance(start, int) or not isinstance(end, int) or not 0 <= start < end <= len(text):
            return False
        if whole and text[start:end] != text.strip()[:400]:
            return False
        return hashlib.sha256(text.encode()).hexdigest()[:16] == ref.get("revision")

    sides = defaultdict(set)
    for ref in tables.get("relation_evidence", []):
        edge, side = edges.get(ref["relation_id"]), ref["side"]
        if not edge or side not in ("from", "to") or not valid(ref, edge[side + "_id"], edge["method"] == "manual"):
            found.append("联系证据指向错误的消息、范围或修订版本")
        sides[ref["relation_id"]].add(side)
    for key, edge in edges.items():
        if sides[key] != {"from", "to"}:
            found.append("联系缺少一端的原话")
        if edge["from_id"] == edge["to_id"] or (edge["kind"] in SYMMETRIC and edge["from_id"] > edge["to_id"]):
            found.append("联系端点方向不符合约定")
    for row in tables.get("relation_dismissals", []):
        refs = json.loads(row["refs"])
        if ({ref["node_id"] for ref in refs} != {row["from_id"], row["to_id"]}
                or not all(valid(ref, ref["node_id"]) for ref in refs)):
            found.append("忽略的联系缺少双端原话")
    for row in tables.get("diagrams", []):
        refs = json.loads(row["source_refs"])
        spec = json.loads(row["spec"])
        if not refs or not all(valid(ref, row["node_id"]) for ref in refs):
            found.append("图示出处指向错误的消息或版本")
        if spec.get("type") != row["template"] or spec.get("version") != row["schema_version"]:
            found.append("图示的模板或版本与内容不一致")
        allowed = {f"m{i + 1}" for i in range(len(refs))}
        if any(not item.get("refs") or not set(item["refs"]) <= allowed for item in spec.get("items", [])):
            found.append("图示内容超出用户确认范围")
    for row in tables.get("graph_positions", []):
        if (row["region_id"], row["view"]) not in views or nodes.get(row["node_id"]) != row["region_id"]:
            found.append("视图坐标指向不存在的视图或其他区域")
    for row in tables.get("graph_views", []):
        area, data = row["region_id"], json.loads(row["content"])
        if data["view"] != row["view"] or data["version"] != row["version"]:
            found.append("视图或者版本号不一致")
        for edge in data["primary"]:
            source = edges.get(edge["id"])
            if not source or source["region_id"] != area or source["kind"] != "hierarchy" or source["status"] != "active" or (
                source["from_id"], source["to_id"]
            ) != (edge["parent"], edge["child"]):
                found.append("分类树引用了失效的包含关系")
        groups = {group["id"] for group in data["groups"]}
        for group in data["groups"]:
            if len(group["members"]) < 2 or any(key not in groups and nodes.get(key) != area for key in group["members"]):
                found.append("分组成员缺失或跨了区域")
            for node, message in group.get("refs", {}).items():
                if nodes.get(node) != area or said.get(message, {}).get("node_id") != node:
                    found.append("分组的命名依据错位")
    return found
