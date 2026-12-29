"""把旧版本的数据库补成现在的样子。图解清理旧版本正文，保留来源锚点。重复执行没有副作用。"""

from collections import defaultdict

from sqlalchemy import text


async def _columns(conn, table: str) -> set[str]:
    rows = await conn.execute(text(f"PRAGMA table_info({table})"))
    return {row[1] for row in rows}


async def _backfill_v1_hierarchy(conn, backfill_depth: bool) -> None:
    rows = (
        await conn.execute(text("SELECT id, region_id, parent_id, created_at FROM nodes"))
    ).all()
    nodes = {row[0]: row for row in rows}
    depths: dict[str, int] = {}
    visiting: set[str] = set()

    def node_depth(node_id: str) -> int:
        if node_id in depths:
            return depths[node_id]
        if node_id in visiting:
            raise ValueError("Legacy node ancestry contains a cycle")
        row = nodes.get(node_id)
        if row is None:
            raise ValueError(f"Legacy parent node does not exist: {node_id}")
        visiting.add(node_id)
        parent_id = row[2]
        if parent_id is None:
            depth = 0
        else:
            parent = nodes.get(parent_id)
            if parent is None or parent[1] != row[1]:
                raise ValueError(f"Legacy node has an invalid parent: {node_id}")
            depth = node_depth(parent_id) + 1
        visiting.remove(node_id)
        depths[node_id] = depth
        return depth

    for node_id in nodes:
        node_depth(node_id)
    if backfill_depth:
        for node_id, depth in depths.items():
            await conn.execute(
                text("UPDATE nodes SET depth = :depth WHERE id = :id"),
                {"depth": depth, "id": node_id},
            )

    region_rows = (await conn.execute(text("SELECT id, root_node_id FROM regions"))).all()
    for region_id, current_root in region_rows:
        if current_root:
            continue
        roots = sorted(
            (row for row in rows if row[1] == region_id and row[2] is None),
            key=lambda row: (str(row[3] or ""), row[0]),
        )
        if roots:
            await conn.execute(
                text("UPDATE regions SET root_node_id = :root_id WHERE id = :region_id"),
                {"root_id": roots[0][0], "region_id": region_id},
            )


def ensure_abstraction_columns(conn) -> None:
    """启动和命令行导入都可能最先打开旧版数据库。"""
    columns = {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(nodes)")}
    for name, ddl in (
        ("virtual", "BOOLEAN NOT NULL DEFAULT 0"),
        ("suggested_question", "TEXT"),
        ("abstraction_reason", "TEXT"),
    ):
        if name not in columns:
            conn.exec_driver_sql(f"ALTER TABLE nodes ADD COLUMN {name} {ddl}")


def ensure_links(conn) -> None:
    """给没有线的节点补上线，清掉两头不全的线。旧版本只认父节点，来回换着用也靠这里对齐。"""
    conn.exec_driver_sql(
        "INSERT INTO links (source_id, target_id, region_id, kind, through) "
        "SELECT child.parent_id, child.id, child.region_id, "
        "CASE WHEN parent.abstraction_reason IS NOT NULL AND child.fork_message_id IS NULL "
        "AND NOT COALESCE(child.legacy_unanchored, 0) THEN 'lift' ELSE 'branch' END, "
        "CASE WHEN COALESCE(child.legacy_unanchored, 0) THEN NULL ELSE child.fork_message_id END "
        "FROM nodes AS child JOIN nodes AS parent ON parent.id = child.parent_id "
        "WHERE NOT EXISTS (SELECT 1 FROM links WHERE source_id = child.parent_id AND target_id = child.id)"
    )
    conn.exec_driver_sql(
        "DELETE FROM links WHERE source_id NOT IN (SELECT id FROM nodes) OR target_id NOT IN (SELECT id FROM nodes)"
    )


def ensure_merges(conn) -> None:
    """旧版本不认识融合，可能删掉了其中的节点。缺了谁就当作已经消解，不让剩下的一直只能看。"""
    conn.exec_driver_sql("DELETE FROM merges WHERE result_id NOT IN (SELECT id FROM nodes)")
    conn.exec_driver_sql(
        "DELETE FROM merge_members WHERE merge_id NOT IN (SELECT id FROM merges) "
        "OR merge_id IN (SELECT merge_id FROM merge_members WHERE node_id NOT IN (SELECT id FROM nodes))"
    )
    conn.exec_driver_sql(
        "UPDATE merges SET dissolved_at = created_at WHERE dissolved_at IS NULL AND id NOT IN (SELECT merge_id FROM merge_members)"
    )


def ensure_figures(conn) -> None:
    """1.12 和更早的版本还能删节点。图示只跟随原节点的完整回答，不能落到同名新节点。"""
    if "spec" not in {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(inline_figure_versions)")}:
        conn.exec_driver_sql("ALTER TABLE inline_figure_versions ADD COLUMN spec TEXT")
    conn.exec_driver_sql("""
        DELETE FROM inline_figures
        WHERE NOT EXISTS (
            SELECT 1 FROM inline_figure_versions v
            JOIN messages m ON m.id = v.message_id AND m.role = 'assistant' AND m.status = 'completed'
            JOIN nodes n ON n.id = m.node_id
            WHERE v.figure_id = inline_figures.id AND v.version = 1 AND m.node_id = inline_figures.node_id
        )
    """)
    for table in ("inline_figure_versions", "inline_figure_edits"):
        conn.exec_driver_sql(f"DELETE FROM {table} WHERE figure_id NOT IN (SELECT id FROM inline_figures)")

    # 主表已有最新结构和现场。历史表只留下定位所需的来源与追问，不重排引用序号。
    conn.exec_driver_sql("""
        UPDATE inline_figure_versions SET source = 'initial' WHERE version = 1 AND source = 'model'
    """)
    conn.exec_driver_sql("""
        DELETE FROM inline_figure_versions
        WHERE message_id IS NULL OR slot IS NULL OR source NOT IN ('initial', 'patch')
    """)
    conn.exec_driver_sql("""
        UPDATE inline_figure_versions SET state = '{}', spec = NULL
        WHERE state != '{}' OR spec IS NOT NULL
    """)


async def upgrade_existing_tables(conn) -> None:
    await conn.run_sync(ensure_abstraction_columns)
    proof_columns = await _columns(conn, "relation_evidence")
    if proof_columns and "exact" not in proof_columns:
        await conn.execute(text("ALTER TABLE relation_evidence ADD COLUMN exact BOOLEAN NOT NULL DEFAULT 0"))
    region_columns = await _columns(conn, "regions")
    for name, ddl in (
        ("color", "TEXT"),
        ("tags", "TEXT"),
        ("root_node_id", "VARCHAR"),
        ("last_active_at", "DATETIME"),
    ):
        if name not in region_columns:
            await conn.execute(text(f"ALTER TABLE regions ADD COLUMN {name} {ddl}"))

    node_columns = await _columns(conn, "nodes")
    needs_depth = "depth" not in node_columns
    needs_legacy_flag = "legacy_unanchored" not in node_columns
    for name, ddl in (
        ("fork_message_id", "VARCHAR"),
        ("legacy_unanchored", "BOOLEAN DEFAULT 0"),
        ("depth", "INTEGER"),
        ("last_active_at", "DATETIME"),
    ):
        if name not in node_columns:
            await conn.execute(text(f"ALTER TABLE nodes ADD COLUMN {name} {ddl}"))
    if needs_legacy_flag:
        await conn.execute(
            text("UPDATE nodes SET legacy_unanchored = 1 WHERE parent_id IS NOT NULL")
        )
    await _backfill_v1_hierarchy(conn, needs_depth)

    message_columns = await _columns(conn, "messages")
    for name, ddl in (
        ("seq", "INTEGER"),
        ("status", "VARCHAR(16) DEFAULT 'completed'"),
        ("request_id", "VARCHAR(64)"),
        ("context_trace", "TEXT"),
    ):
        if name not in message_columns:
            await conn.execute(text(f"ALTER TABLE messages ADD COLUMN {name} {ddl}"))
    await conn.execute(text("UPDATE messages SET status = 'completed' WHERE status IS NULL"))
    # 旧版没记活动时间，用最后一条消息的时间补上，区域才能按最近活动排序
    await conn.execute(
        text(
            "UPDATE regions SET last_active_at = (SELECT MAX(messages.created_at) FROM messages "
            "JOIN nodes ON messages.node_id = nodes.id WHERE nodes.region_id = regions.id) "
            "WHERE last_active_at IS NULL"
        )
    )

    needs_seq = "seq" not in message_columns
    if needs_seq:
        rows = (
            await conn.execute(
                text("SELECT id, node_id FROM messages ORDER BY node_id, created_at, id")
            )
        ).all()
        sequences: defaultdict[str, int] = defaultdict(int)
        for message_id, node_id in rows:
            sequences[node_id] += 1
            await conn.execute(
                text("UPDATE messages SET seq = :seq WHERE id = :id"),
                {"seq": sequences[node_id], "id": message_id},
            )
    else:
        await conn.execute(text("UPDATE messages SET seq = 0 WHERE seq IS NULL"))
        rows = (await conn.execute(text("SELECT DISTINCT node_id FROM messages WHERE seq = 0"))).all()
        for (node_id,) in rows:
            messages = (
                await conn.execute(
                    text("SELECT id FROM messages WHERE node_id = :node_id ORDER BY created_at, id"),
                    {"node_id": node_id},
                )
            ).all()
            used = {
                row[0]
                for row in (
                    await conn.execute(
                        text("SELECT seq FROM messages WHERE node_id = :node_id AND seq > 0"),
                        {"node_id": node_id},
                    )
                ).all()
            }
            next_seq = 1
            for (message_id,) in messages:
                row_seq = (
                    await conn.execute(text("SELECT seq FROM messages WHERE id = :id"), {"id": message_id})
                ).scalar()
                if row_seq:
                    continue
                while next_seq in used:
                    next_seq += 1
                await conn.execute(
                    text("UPDATE messages SET seq = :seq WHERE id = :id"),
                    {"seq": next_seq, "id": message_id},
                )
                used.add(next_seq)

    summary_columns = await _columns(conn, "node_summaries")
    if "through_seq" not in summary_columns:
        await conn.execute(text("ALTER TABLE node_summaries ADD COLUMN through_seq INTEGER DEFAULT 0"))
    await conn.execute(
        text(
            "UPDATE node_summaries SET through_seq = MIN(message_count, "
            "(SELECT COALESCE(MAX(seq), 0) FROM messages WHERE messages.node_id = node_summaries.node_id)) "
            "WHERE through_seq IS NULL OR through_seq = 0"
        )
    )


def ensure_practices(conn):
    """旧应用删除过的回答不再保留对应的练习。"""
    conn.exec_driver_sql("""
        DELETE FROM answer_practices WHERE NOT EXISTS (
          SELECT 1 FROM messages m JOIN nodes n ON n.id = m.node_id
          WHERE m.id = answer_practices.message_id AND m.node_id = answer_practices.node_id
          AND m.role = 'assistant' AND m.status = 'completed'
        )
    """)
    conn.exec_driver_sql("""
        DELETE FROM practice_cases WHERE practice_id NOT IN (SELECT id FROM answer_practices)
          OR figure_id NOT IN (SELECT id FROM inline_figures)
    """)
