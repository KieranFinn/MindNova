"""将派生材料的生命周期绑定到来源。旧应用删除节点、清空区域或退回胶囊时同样执行。"""
from infra import mkl_schema, research_schema  # noqa: F401 注册独立协议的元数据
from infra.mkl_upgrade import ensure_mkl
from infra.research_region_schema import ensure_research_regions
from infra.inspiration_schema import ensure_inspiration


def ensure_study(conn) -> None:
    run = conn.exec_driver_sql
    run("CREATE INDEX IF NOT EXISTS ix_steps_region_order ON region_steps(region_id,seq)")
    run("CREATE INDEX IF NOT EXISTS ix_steps_study_lookup ON region_steps(region_id,node_id,kind,seq)")
    run("CREATE INDEX IF NOT EXISTS ix_steps_question ON region_steps(region_id,node_id,data,seq) WHERE kind='sent'")
    # 旧应用不一定安装过这些触发器，恢复备份时仍要先对齐现有资料。
    for table in ("study_facts", "card_proposals", "local_work"):
        run(f"""
            DELETE FROM {table} WHERE NOT EXISTS (
                SELECT 1 FROM nodes n JOIN messages m ON n.id=m.node_id
                WHERE n.id={table}.node_id AND n.region_id={table}.region_id AND m.id={table}.message_id
                  AND m.status='completed' AND m.role='assistant'
            )
        """)
    run("DELETE FROM study_facts WHERE NOT EXISTS (SELECT 1 FROM region_steps s WHERE s.seq=study_facts.seq "
        "AND s.region_id=study_facts.region_id AND s.node_id=study_facts.node_id AND s.kind='study')")
    run("DELETE FROM card_editions WHERE card_id NOT IN (SELECT id FROM knowledge_cards)")
    run("DELETE FROM study_preferences WHERE region_id NOT IN (SELECT id FROM regions)")
    run("UPDATE local_work SET state='pending' WHERE state='working' AND kind='card.local' AND attempts<3")
    run("UPDATE local_work SET state='stopped' WHERE state='working'")
    children = ("study_facts", "local_work", "card_proposals")
    orphaned = " ".join(f"DELETE FROM {table} WHERE node_id=OLD.id;" for table in children)
    message = " ".join(f"DELETE FROM {table} WHERE message_id=OLD.id;" for table in children)
    region = " ".join(f"DELETE FROM {table} WHERE region_id=OLD.id;" for table in (*children, "study_preferences"))
    for name, action, body in (
        ("move", "AFTER UPDATE OF region_id ON nodes WHEN OLD.region_id <> NEW.region_id", orphaned),
        ("node", "AFTER DELETE ON nodes", orphaned),
        ("region", "AFTER DELETE ON regions", region),
        ("message", "AFTER DELETE ON messages", message),
        ("edit", "AFTER UPDATE OF status,content ON messages WHEN OLD.status='completed' "
                 "AND (OLD.status<>NEW.status OR OLD.content<>NEW.content)", message),
        ("step", "AFTER DELETE ON region_steps", "DELETE FROM study_facts WHERE seq=OLD.seq;"),
        ("card", "AFTER DELETE ON knowledge_cards",
         "DELETE FROM card_editions WHERE card_id=OLD.id; "
         "DELETE FROM card_proposals WHERE target_id=OLD.id; "
         "DELETE FROM study_facts WHERE subject_id=OLD.id AND kind LIKE 'card.%'; "
         "DELETE FROM local_work WHERE message_id=OLD.source_message_id; "
         "UPDATE card_proposals SET state='removed',content='' WHERE message_id=OLD.source_message_id;"),
    ):
        run(f"CREATE TRIGGER IF NOT EXISTS mn_study_{name}_v1 {action} BEGIN {body} END")
    ensure_research_regions(conn)
    ensure_mkl(conn)
    ensure_inspiration(conn)
