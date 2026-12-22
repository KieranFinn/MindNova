import argparse
import sqlite3
from pathlib import Path


V1_SCHEMA_PATH = Path(__file__).with_name("v1_schema.sql")


def generate(path: Path, orphan: bool = False) -> None:
    if path.exists():
        raise FileExistsError(path)
    with sqlite3.connect(path) as db:
        db.executescript(V1_SCHEMA_PATH.read_text(encoding="utf-8"))
        db.execute(
            """
            INSERT INTO regions
                (id, name, description, color, tags, created_at, last_active_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "region-v1", "合成旧区", "真实 V1 结构上的合成数据", "#336699",
                '["legacy","migration"]', "2024-01-01T00:00:00", "2024-01-01T00:10:00",
            ),
        )
        nodes = [
            (
                "root-v1", "region-v1", None, "根节点",
                "2024-01-01T00:00:00", "2024-01-01T00:04:00",
            ),
            (
                "child-v1", "region-v1", "root-v1", "旧子节点",
                "2024-01-01T00:01:00", "2024-01-01T00:07:00",
            ),
        ]
        db.executemany(
            """
            INSERT INTO nodes
                (id, region_id, parent_id, title, created_at, last_active_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            nodes,
        )
        db.execute(
            "INSERT INTO edges (id, source, target, region_id) VALUES (?, ?, ?, ?)",
            ("edge-v1", "root-v1", "child-v1", "region-v1"),
        )
        messages = [
            ("m1-v1", "root-v1", "user", "旧问题一", "2024-01-01T00:02:00"),
            ("m2-v1", "root-v1", "assistant", "旧回答一", "2024-01-01T00:03:00"),
            ("m3-v1", "root-v1", "user", "旧问题二", "2024-01-01T00:04:00"),
            ("m4-v1", "root-v1", "assistant", "旧回答二", "2024-01-01T00:05:00"),
            ("m5-v1", "child-v1", "user", "子节点问题", "2024-01-01T00:06:00"),
            ("m6-v1", "child-v1", "assistant", "子节点回答", "2024-01-01T00:07:00"),
        ]
        db.executemany(
            "INSERT INTO messages (id, node_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
            messages,
        )
        db.execute(
            """
            INSERT INTO knowledge_points
                (id, region_id, content, summary, source_node_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "knowledge-v1", "region-v1", "旧知识点原文", "旧知识点摘要", "root-v1",
                "2024-01-01T00:08:00", "2024-01-01T00:09:00",
            ),
        )
        db.execute(
            """
            INSERT INTO llm_cache
                (id, session_id, model, messages_hash, response, created_at, last_accessed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "cache-v1", "root-v1", "legacy-model", "legacy-hash", "旧缓存响应",
                "2024-01-01T00:09:00", "2024-01-01T00:10:00",
            ),
        )
        if orphan:
            db.execute(
                """
                INSERT INTO nodes
                    (id, region_id, parent_id, title, created_at, last_active_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    "orphan-v1", "missing-region", None, "孤儿",
                    "2024-01-01T00:09:00", "2024-01-01T00:09:00",
                ),
            )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate synthetic rows on the exact V1 schema from commit 56aa7c0"
    )
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--orphan", action="store_true")
    args = parser.parse_args()
    generate(args.output, args.orphan)
    print(args.output.resolve())


if __name__ == "__main__":
    main()
