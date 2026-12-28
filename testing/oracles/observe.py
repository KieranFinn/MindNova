"""直接读数据库文件，看真正存下了什么。只读打开，不经过应用的任何代码。"""

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

from testing.oracles.knowledge import clean_step
from testing.oracles.observe_knowledge import inspect_knowledge, project_knowledge
from testing.oracles.receipt import observed
from testing.runner.bindings import Bindings

Tables = dict[str, list[dict[str, Any]]]
# 旧版本留下的表，只核对没有人往里写
LEGACY = ("edges", "knowledge_points", "llm_cache")


def read(database: Path) -> Tables:
    """同一个只读事务里读出全部内容，前后不会对不上。"""
    with closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only = ON")
        db.execute("BEGIN")
        names = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
        return {name: [dict(row) for row in db.execute(f'SELECT * FROM "{name}"')] for name in sorted(names)}


def steps_of(tables: Tables, names: Bindings) -> list[dict[str, Any]]:
    """原始的演化记录，按写下的先后。编号换成名字，序号另放。"""
    return [
        clean_step({
            "region": names.named(row["region_id"]), "kind": row["kind"], "node": names.named(row["node_id"]),
            "data": names.named(json.loads(row["data"])), "inferred": bool(row["inferred"]), "seq": row["seq"],
        })
        for row in sorted(tables["region_steps"], key=lambda row: row["seq"])
    ]


def rounds_of(messages: list[dict[str, Any]]) -> int:
    """问和答都完整才算一轮。"""
    return sum(item["role"] == "assistant" and item["status"] == "completed" for item in messages)


def project(tables: Tables, names: Bindings) -> dict[str, Any]:
    """整理成和小账本一样的形状。只有名字和内容，没有这一次才有的编号和时间。"""
    name = names.named
    lines: dict[str, list[list[Any]]] = {}
    for row in tables["links"]:
        lines.setdefault(row["target_id"], []).append([name(row["source_id"]), row["kind"], name(row["through"])])
    held = {row["node_id"]: name(row["merge_id"]) for row in tables.get("merge_members", []) if row["role"] == "source"}
    born = {row["result_id"]: name(row["id"]) for row in tables.get("merges", [])}
    aside = {row["node_id"] for row in tables.get("node_placements", [])}
    messages: dict[str, list[dict[str, Any]]] = {}
    for row in sorted(tables["messages"], key=lambda row: (row["node_id"], row["seq"])):
        messages.setdefault(name(row["node_id"]), []).append({
            "id": name(row["id"]), "seq": row["seq"], "role": row["role"], "status": row["status"], "request": name(row["request_id"]),
            "text": row["content"], "receipt": name(observed(json.loads(row["context_trace"]))) if row["context_trace"] else None,
        })
    return {
        "regions": {name(row["id"]): {"name": row["name"], "root": name(row["root_node_id"])} for row in tables["regions"]},
        "nodes": {
            name(row["id"]): {
                "region": name(row["region_id"]), "title": row["title"], "parent": name(row["parent_id"]), "fork": name(row["fork_message_id"]),
                "depth": row["depth"], "virtual": bool(row["virtual"]), "asks": row["suggested_question"],
                "lifted": bool(row["abstraction_reason"]), "sources": sorted(lines.get(row["id"], []), key=str),
                "lockedBy": held.get(row["id"]), "mergeId": born.get(row["id"]), "placement": "independent" if row["id"] in aside else "main",
            }
            for row in tables["nodes"]
        },
        "messages": messages,
        "cards": {
            name(row["id"]): {"region": name(row["region_id"]), "node": name(row["node_id"]), "source": name(row["source_message_id"])}
            for row in tables["knowledge_cards"]
        },
        "reports": {name(row["id"]): {"region": name(row["region_id"]), "stale": bool(row["stale"])} for row in tables["reports"]},
        "layout": {f'{name(row["region_id"])}/{name(row["node_id"])}': [round(row["x"], 2), round(row["y"], 2)] for row in tables["node_layouts"]},
        "generating": sorted(name(row["node_id"]) for row in tables["generations"]),
        "paid": [[row["action"], name(row["region_id"]), row["state"]] for row in tables.get("operation_requests", [])],
        **project_knowledge(tables, names),
    }


def dangling(tables: Tables) -> list[str]:
    """指向不存在的东西的引用。删除之后最容易留下它们。"""
    nodes = {row["id"]: row["region_id"] for row in tables["nodes"]}
    regions = {row["id"] for row in tables["regions"]} | {"capsules"}
    said = {row["id"]: row["node_id"] for row in tables["messages"]}
    found = [f"节点 {row['title']} 的区域不在了" for row in tables["nodes"] if row["region_id"] not in regions]
    found += [f"节点 {row['title']} 的上级不在了" for row in tables["nodes"] if row["parent_id"] and row["parent_id"] not in nodes]
    found += ["一条消息的节点不在了" for row in tables["messages"] if row["node_id"] not in nodes]
    found += ["一条线的一头不在了" for row in tables["links"] if row["source_id"] not in nodes or row["target_id"] not in nodes]
    found += ["一条线跨了区域" for row in tables["links"] if nodes.get(row["source_id"]) != nodes.get(row["target_id"])]
    found += ["一条线的截止位置不在来源节点里" for row in tables["links"] if row["through"] and said.get(row["through"]) != row["source_id"]]
    found += ["一张知识卡没有来处" for row in tables["knowledge_cards"] if row["source_message_id"] not in said or row["node_id"] not in nodes]
    found += ["独立区里放着不在的节点" for row in tables.get("node_placements", []) if row["node_id"] not in nodes]
    found += ["一个位置指着不在的节点" for row in tables["node_layouts"] if row["node_id"] not in nodes]
    found += ["一份报告的区域不在了" for row in tables["reports"] if row["region_id"] not in regions]
    found += ["一步记录的区域不在了" for row in tables["region_steps"] if row["region_id"] not in regions]
    found += ["一笔付费登记的区域不在了" for row in tables.get("operation_requests", []) if row["region_id"] not in regions]
    found += ["上级节点跨了区域" for row in tables["nodes"] if row["parent_id"] and nodes.get(row["parent_id"]) != row["region_id"]]
    found += ["区域入口不属于本区" for row in tables["regions"] if nodes.get(row["root_node_id"]) != row["id"]]
    found += ["摘要的节点不在了" for row in tables.get("node_summaries", []) if row["node_id"] not in nodes]
    found += ["知识卡来源错位" for row in tables["knowledge_cards"] if said.get(row["source_message_id"]) != row["node_id"]]
    for table in ("node_layouts", "knowledge_cards", "diagrams", "capsule_adoptions", "merge_members", "node_placements"):
        found += [f"{table} 跨了区域" for row in tables.get(table, [])
                  if not row.get("returned_by") and nodes.get(row["node_id"]) != row["region_id"]]
    for table in ("semantic_relations", "relation_dismissals"):
        found += [f"{table} 跨了区域" for row in tables.get(table, [])
                  if any(nodes.get(row[side]) != row["region_id"] for side in ("from_id", "to_id"))]
    return found + inspect_knowledge(tables)
