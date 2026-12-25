import argparse
import hashlib
import json
import sqlite3
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from infra.db import (
    Base,
    DBEdge,
    DBKnowledgePoint,
    DBLLMCache,
    DBMessage,
    DBNode,
    DBNodeSummary,
    DBRegion,
)
from infra.upgrade import ensure_abstraction_columns


V1_TABLES = ("regions", "nodes", "edges", "messages", "knowledge_points", "llm_cache")
SOURCE_TABLES = (*V1_TABLES, "node_summaries")
MODELS = {
    "regions": DBRegion,
    "nodes": DBNode,
    "edges": DBEdge,
    "messages": DBMessage,
    "knowledge_points": DBKnowledgePoint,
    "llm_cache": DBLLMCache,
    "node_summaries": DBNodeSummary,
}
REQUIRED_COLUMNS = {
    "regions": {"id", "name", "description", "color", "tags", "created_at", "last_active_at"},
    "nodes": {"id", "region_id", "parent_id", "title", "created_at", "last_active_at"},
    "edges": {"id", "source", "target", "region_id"},
    "messages": {"id", "node_id", "role", "content", "created_at"},
    "knowledge_points": {
        "id", "region_id", "content", "summary", "source_node_id", "created_at", "updated_at",
    },
    "llm_cache": {
        "id", "session_id", "model", "messages_hash", "response", "created_at", "last_accessed_at",
    },
    "node_summaries": {"id", "node_id", "content", "message_count", "created_at"},
}


class MigrationError(RuntimeError):
    pass


class MigrationConflictError(MigrationError):
    def __init__(self, source: Path, target: Path, conflicts: list[dict[str, Any]]):
        self.conflicts = conflicts
        self.report = {
            "status": "conflict",
            "source": str(source),
            "target": str(target),
            "conflict_count": len(conflicts),
            "conflicts": conflicts,
        }
        super().__init__(
            f"Migration found {len(conflicts)} content conflict(s); target transaction was rolled back"
        )


def checksum(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _datetime(
    value: Any,
    table: str,
    row_id: str,
    field: str,
    *,
    required: bool = True,
) -> datetime | None:
    if value is None or value == "":
        if required:
            raise MigrationError(f"Invalid field {table}.{row_id}.{field}: datetime is required")
        return None
    try:
        if isinstance(value, datetime):
            parsed = value
        else:
            parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError) as error:
        raise MigrationError(f"Invalid field {table}.{row_id}.{field}: {value!r}") from error
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def _rows(source: sqlite3.Connection, table: str, optional: bool = False) -> list[dict[str, Any]]:
    try:
        columns = {row[1] for row in source.execute(f"PRAGMA table_info({table})")}
        if not columns:
            if optional:
                return []
            raise MigrationError(f"Missing V1 table: {table}")
        missing = sorted(REQUIRED_COLUMNS[table] - columns)
        if missing:
            raise MigrationError(f"Missing V1 columns in {table}: {', '.join(missing)}")
        source.row_factory = sqlite3.Row
        return [dict(row) for row in source.execute(f"SELECT * FROM {table}")]
    except sqlite3.OperationalError as error:
        if optional and "no such table" in str(error):
            return []
        raise MigrationError(f"Unable to read V1 table {table}: {error}") from error


def read_v1(source_path: Path) -> dict[str, list[dict[str, Any]]]:
    uri = f"file:{source_path.resolve().as_posix()}?mode=ro"
    try:
        with sqlite3.connect(uri, uri=True) as source:
            source.execute("PRAGMA query_only = ON")
            return {
                table: _rows(source, table, optional=table == "node_summaries")
                for table in SOURCE_TABLES
            }
    except sqlite3.DatabaseError as error:
        raise MigrationError(f"Unable to open V1 source read-only: {error}") from error


def _validate_and_derive(
    data: dict[str, list[dict[str, Any]]],
) -> tuple[dict[str, str], dict[str, int], dict[str, int]]:
    duplicate_ids = 0
    for table in SOURCE_TABLES:
        counts = Counter(row.get("id") for row in data[table])
        duplicate_ids += sum(count - 1 for count in counts.values() if count > 1)
    if duplicate_ids:
        raise MigrationError(f"Source contains {duplicate_ids} duplicate IDs")

    region_ids = {row["id"] for row in data["regions"]}
    node_ids = {row["id"] for row in data["nodes"]}
    nodes_by_id = {row["id"]: row for row in data["nodes"]}
    orphans: list[str] = []
    orphans.extend(
        f"nodes.{row['id']}.region_id" for row in data["nodes"] if row["region_id"] not in region_ids
    )
    orphans.extend(
        f"nodes.{row['id']}.parent_id"
        for row in data["nodes"]
        if row["parent_id"] and row["parent_id"] not in node_ids
    )
    orphans.extend(
        f"messages.{row['id']}.node_id" for row in data["messages"] if row["node_id"] not in node_ids
    )
    orphans.extend(
        f"node_summaries.{row['id']}.node_id"
        for row in data["node_summaries"]
        if row["node_id"] not in node_ids
    )
    orphans.extend(
        f"edges.{row['id']}.region_id" for row in data["edges"] if row["region_id"] not in region_ids
    )
    orphans.extend(
        f"knowledge_points.{row['id']}.region_id"
        for row in data["knowledge_points"]
        if row["region_id"] not in region_ids
    )
    for edge in data["edges"]:
        for field in ("source", "target"):
            node = nodes_by_id.get(edge[field])
            if node is None or node["region_id"] != edge["region_id"]:
                orphans.append(f"edges.{edge['id']}.{field}")
    for point in data["knowledge_points"]:
        source_node_id = point["source_node_id"]
        if source_node_id is not None:
            source_node = nodes_by_id.get(source_node_id)
            if source_node is None or source_node["region_id"] != point["region_id"]:
                orphans.append(f"knowledge_points.{point['id']}.source_node_id")
    for node in data["nodes"]:
        if node["parent_id"]:
            parent = nodes_by_id.get(node["parent_id"])
            if parent and parent["region_id"] != node["region_id"]:
                orphans.append(f"nodes.{node['id']}.parent_id(region mismatch)")

    depths: dict[str, int] = {}
    visiting: set[str] = set()

    def derive_depth(node_id: str) -> int:
        if node_id in depths:
            return depths[node_id]
        if node_id in visiting:
            raise MigrationError(f"Source node hierarchy contains a cycle at {node_id}")
        row = nodes_by_id[node_id]
        visiting.add(node_id)
        parent_id = row["parent_id"]
        if parent_id is None:
            depth = 0
        elif parent_id in nodes_by_id:
            depth = derive_depth(parent_id) + 1
        else:
            visiting.remove(node_id)
            depths[node_id] = 0
            return 0
        visiting.remove(node_id)
        depths[node_id] = depth
        return depth

    for node_id in nodes_by_id:
        derive_depth(node_id)
    for node in data["nodes"]:
        if "depth" in node and node["depth"] is not None and int(node["depth"]) != depths[node["id"]]:
            raise MigrationError(f"Source depth does not match parent hierarchy: nodes.{node['id']}")

    roots: dict[str, str] = {}
    for region in data["regions"]:
        region_roots = sorted(
            (
                row for row in data["nodes"]
                if row["region_id"] == region["id"] and row["parent_id"] is None
            ),
            key=lambda row: (str(row["created_at"] or ""), row["id"]),
        )
        declared_root = region.get("root_node_id")
        if declared_root:
            root = nodes_by_id.get(declared_root)
            if (
                root is None
                or root["region_id"] != region["id"]
                or root["parent_id"] is not None
            ):
                orphans.append(f"regions.{region['id']}.root_node_id")
            else:
                roots[region["id"]] = declared_root
        elif region_roots:
            roots[region["id"]] = region_roots[0]["id"]
        else:
            orphans.append(f"regions.{region['id']}(no root node)")

    if orphans:
        raise MigrationError(f"Source contains orphan rows or invalid relations: {sorted(set(orphans))}")
    return roots, depths, {"orphans": 0, "duplicate_ids": 0}


def _target_rows(
    data: dict[str, list[dict[str, Any]]],
    roots: dict[str, str],
    depths: dict[str, int],
) -> dict[str, list[dict[str, Any]]]:
    ordered_messages = sorted(
        data["messages"], key=lambda row: (row["node_id"], str(row["created_at"] or ""), row["id"])
    )
    sequences: defaultdict[str, int] = defaultdict(int)
    message_sequences: dict[str, int] = {}
    for row in ordered_messages:
        sequences[row["node_id"]] += 1
        message_sequences[row["id"]] = sequences[row["node_id"]]

    target = {table: [] for table in SOURCE_TABLES}
    for row in data["regions"]:
        target["regions"].append({
            "id": row["id"],
            "name": row["name"],
            "description": row["description"],
            "color": row["color"],
            "tags": row["tags"],
            "root_node_id": roots[row["id"]],
            "created_at": _datetime(row["created_at"], "regions", row["id"], "created_at"),
            "last_active_at": _datetime(
                row["last_active_at"], "regions", row["id"], "last_active_at", required=False
            ),
        })
    for row in data["nodes"]:
        target["nodes"].append({
            "id": row["id"],
            "region_id": row["region_id"],
            "parent_id": row["parent_id"],
            "fork_message_id": None,
            "legacy_unanchored": row["parent_id"] is not None,
            "title": row["title"],
            "depth": depths[row["id"]],
            "created_at": _datetime(row["created_at"], "nodes", row["id"], "created_at"),
            "last_active_at": _datetime(
                row["last_active_at"], "nodes", row["id"], "last_active_at", required=False
            ),
        })
    for row in data["edges"]:
        target["edges"].append({
            "id": row["id"], "source": row["source"], "target": row["target"], "region_id": row["region_id"],
        })
    for row in data["messages"]:
        target["messages"].append({
            "id": row["id"],
            "node_id": row["node_id"],
            "seq": message_sequences[row["id"]],
            "role": row["role"],
            "content": row["content"],
            "status": "completed",
            "request_id": None,
            "created_at": _datetime(row["created_at"], "messages", row["id"], "created_at"),
        })
    for row in data["knowledge_points"]:
        target["knowledge_points"].append({
            "id": row["id"],
            "region_id": row["region_id"],
            "content": row["content"],
            "summary": row["summary"],
            "source_node_id": row["source_node_id"],
            "created_at": _datetime(
                row["created_at"], "knowledge_points", row["id"], "created_at", required=False
            ),
            "updated_at": _datetime(
                row["updated_at"], "knowledge_points", row["id"], "updated_at", required=False
            ),
        })
    for row in data["llm_cache"]:
        target["llm_cache"].append({
            "id": row["id"],
            "session_id": row["session_id"],
            "model": row["model"],
            "messages_hash": row["messages_hash"],
            "response": row["response"],
            "created_at": _datetime(
                row["created_at"], "llm_cache", row["id"], "created_at", required=False
            ),
            "last_accessed_at": _datetime(
                row["last_accessed_at"], "llm_cache", row["id"], "last_accessed_at", required=False
            ),
        })
    for row in data["node_summaries"]:
        try:
            message_count = int(row["message_count"])
        except (TypeError, ValueError) as error:
            raise MigrationError(
                f"Invalid field node_summaries.{row['id']}.message_count: {row['message_count']!r}"
            ) from error
        if message_count < 0:
            raise MigrationError(f"Invalid field node_summaries.{row['id']}.message_count: negative")
        target["node_summaries"].append({
            "id": row["id"],
            "node_id": row["node_id"],
            "content": row["content"],
            "message_count": message_count,
            "through_seq": min(message_count, sequences[row["node_id"]]),
            "created_at": _datetime(row["created_at"], "node_summaries", row["id"], "created_at"),
        })
    return target


def _json_value(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.isoformat()
    if value is None or isinstance(value, (str, int, float, bool, list, dict)):
        return value
    return repr(value)


def _find_conflicts(
    session: Session,
    expected: dict[str, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    conflicts: list[dict[str, Any]] = []
    for table in SOURCE_TABLES:
        model = MODELS[table]
        for row in expected[table]:
            existing = session.get(model, row["id"])
            if existing is None:
                continue
            for field, source_value in row.items():
                target_value = getattr(existing, field)
                if target_value != source_value:
                    conflicts.append({
                        "table": table,
                        "id": row["id"],
                        "field": field,
                        "source_value": _json_value(source_value),
                        "target_value": _json_value(target_value),
                    })
    for row in expected["messages"]:
        collisions = session.scalars(
            select(DBMessage).where(
                DBMessage.node_id == row["node_id"],
                DBMessage.seq == row["seq"],
                DBMessage.id != row["id"],
            )
        ).all()
        for collision in collisions:
            conflicts.append({
                "table": "messages",
                "id": row["id"],
                "field": "node_id+seq",
                "source_value": [row["node_id"], row["seq"]],
                "target_value": {"conflicting_message_id": collision.id},
            })
    return sorted(conflicts, key=lambda item: (item["table"], item["id"], item["field"]))


def _verify_target_relations(session: Session, expected: dict[str, list[dict[str, Any]]]) -> None:
    conflicts: list[dict[str, Any]] = []

    def check(row: dict[str, Any], table: str, valid: bool, relation: str, detail: str) -> None:
        if not valid:
            conflicts.append({
                "table": table,
                "id": row["id"],
                "field": relation,
                "source_value": row.get(relation),
                "target_value": detail,
            })

    for row in expected["regions"]:
        root = session.get(DBNode, row["root_node_id"])
        check(row, "regions", bool(root and root.region_id == row["id"] and root.parent_id is None), "root_node_id", "missing or invalid target root")
    for row in expected["nodes"]:
        region = session.get(DBRegion, row["region_id"])
        check(row, "nodes", region is not None, "region_id", "missing target region")
        if row["parent_id"]:
            parent = session.get(DBNode, row["parent_id"])
            check(row, "nodes", bool(parent and parent.region_id == row["region_id"]), "parent_id", "missing or cross-region target parent")
    for row in expected["messages"]:
        check(row, "messages", session.get(DBNode, row["node_id"]) is not None, "node_id", "missing target node")
    for row in expected["edges"]:
        region = session.get(DBRegion, row["region_id"])
        source = session.get(DBNode, row["source"])
        target = session.get(DBNode, row["target"])
        valid = bool(
            region and source and target
            and source.region_id == row["region_id"]
            and target.region_id == row["region_id"]
        )
        check(row, "edges", valid, "region_id", "edge endpoints must exist in the same target region")
    for row in expected["knowledge_points"]:
        region = session.get(DBRegion, row["region_id"])
        source = session.get(DBNode, row["source_node_id"]) if row["source_node_id"] else None
        valid = region is not None and (
            row["source_node_id"] is None or bool(source and source.region_id == row["region_id"])
        )
        check(row, "knowledge_points", valid, "source_node_id", "missing or cross-region target source")
    for row in expected["node_summaries"]:
        check(row, "node_summaries", session.get(DBNode, row["node_id"]) is not None, "node_id", "missing target node")
    if conflicts:
        raise MigrationError(f"Target relationship verification failed: {json.dumps(conflicts, ensure_ascii=False)}")


def _target_counts(session: Session) -> dict[str, int]:
    return {
        table: int(session.scalar(select(func.count()).select_from(model)) or 0)
        for table, model in MODELS.items()
    }


def migrate_v1(source_path: Path, target_path: Path, fail_after: int | None = None) -> dict[str, Any]:
    source_path = source_path.resolve()
    target_path = target_path.resolve()
    if source_path == target_path:
        raise MigrationError("Source and target databases must be different files")
    before = checksum(source_path)
    data = read_v1(source_path)
    roots, depths, validation = _validate_and_derive(data)
    expected = _target_rows(data, roots, depths)
    if checksum(source_path) != before:
        raise MigrationError("Source changed while it was being read")

    from sqlalchemy import create_engine

    engine = create_engine(f"sqlite:///{target_path}")
    writes = 0
    inserted = {table: 0 for table in SOURCE_TABLES}
    try:
        with engine.begin() as connection:
            Base.metadata.create_all(connection)
            ensure_abstraction_columns(connection)
        with Session(engine) as session:
            with session.begin():
                conflicts = _find_conflicts(session, expected)
                if conflicts:
                    raise MigrationConflictError(source_path, target_path, conflicts)

                def checkpoint() -> None:
                    nonlocal writes
                    writes += 1
                    if fail_after is not None and writes > fail_after:
                        raise MigrationError(f"Injected migration failure after {fail_after} writes")

                for table in SOURCE_TABLES:
                    model = MODELS[table]
                    for row in expected[table]:
                        checkpoint()
                        if session.get(model, row["id"]) is None:
                            session.add(model(**row))
                            inserted[table] += 1
                session.flush()
                conflicts = _find_conflicts(session, expected)
                if conflicts:
                    raise MigrationConflictError(source_path, target_path, conflicts)
                _verify_target_relations(session, expected)
                if checksum(source_path) != before:
                    raise MigrationError("Source checksum changed during migration")
        with Session(engine) as session:
            target_counts = _target_counts(session)
    finally:
        engine.dispose()

    after = checksum(source_path)
    if after != before:
        raise MigrationError("Source checksum changed during migration")
    return {
        "status": "ok",
        "source": str(source_path),
        "target": str(target_path),
        "source_sha256_before": before,
        "source_sha256_after": after,
        "source_counts": {table: len(rows) for table, rows in data.items()},
        "target_counts": target_counts,
        "inserted_counts": inserted,
        "verified_fields": sum(len(row) for table in SOURCE_TABLES for row in expected[table]),
        "content_consistent": True,
        "relations_valid": True,
        "conflicts": [],
        **validation,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Read-only V1 to Hybrid SQLite migration")
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--fail-after", type=int)
    args = parser.parse_args()
    try:
        result = migrate_v1(args.source, args.target, args.fail_after)
    except MigrationConflictError as error:
        print(json.dumps(error.report, ensure_ascii=False, indent=2))
        raise SystemExit(2) from None
    except MigrationError as error:
        print(json.dumps({"status": "error", "message": str(error)}, ensure_ascii=False, indent=2))
        raise SystemExit(1) from None
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
