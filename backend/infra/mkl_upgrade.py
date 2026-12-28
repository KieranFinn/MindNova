"""旧内容按需只读映射。只给新关联添加来源生命周期约束。"""


def ensure_mkl(conn) -> None:
    run = conn.exec_driver_sql
    run("DELETE FROM mkl_sources WHERE card_id NOT IN (SELECT id FROM knowledge_cards) "
        "OR message_id NOT IN (SELECT id FROM messages)")
    run("DELETE FROM mel_sources WHERE case_id NOT IN (SELECT id FROM practice_cases)")
    run("DELETE FROM mkl_relations WHERE source_card NOT IN (SELECT id FROM knowledge_cards) "
        "OR target_card NOT IN (SELECT id FROM knowledge_cards) OR seq NOT IN (SELECT seq FROM study_facts)")
    run("DELETE FROM mkl_receipts WHERE NOT EXISTS (SELECT 1 FROM messages m JOIN nodes n ON n.id=m.node_id "
        "WHERE m.id=mkl_receipts.message_id AND n.id=mkl_receipts.node_id AND n.region_id=mkl_receipts.region_id "
        "AND m.role='assistant' AND m.status='completed')")
    run("""CREATE TRIGGER IF NOT EXISTS mn_language_receipt_v1 BEFORE INSERT ON local_work
           WHEN NEW.kind='card.local' AND EXISTS (
               SELECT 1 FROM mkl_receipts WHERE message_id=NEW.message_id AND source_revision=NEW.revision
               AND region_id=NEW.region_id AND node_id=NEW.node_id
           ) BEGIN SELECT RAISE(IGNORE); END""")
    # 删除、移区和来源撤销都要清除两端引用。独立的正式卡不会随对方撤销而丢失。
    drop = ("DELETE FROM study_facts WHERE seq IN (SELECT seq FROM mkl_relations WHERE {where}); "
            "DELETE FROM mkl_relations WHERE {where};")
    origin = "SELECT card_id FROM mkl_sources WHERE message_id=OLD.id"
    cards = "SELECT id FROM knowledge_cards WHERE node_id=OLD.id"
    for key, action, sql in (
        ("card", "AFTER DELETE ON knowledge_cards",
         drop.format(where="source_card=OLD.id OR target_card=OLD.id") + "DELETE FROM mkl_sources WHERE card_id=OLD.id;"),
        ("message", "AFTER DELETE ON messages",
         drop.format(where=f"source_card IN ({origin}) OR target_card IN ({origin})")
         + "DELETE FROM mkl_sources WHERE message_id=OLD.id;"),
        ("move", "AFTER UPDATE OF region_id ON nodes WHEN OLD.region_id<>NEW.region_id",
         drop.format(where=f"source_card IN ({cards}) OR target_card IN ({cards})")),
        ("source", "AFTER UPDATE OF content,status ON messages WHEN OLD.status='completed' "
                   "AND (OLD.status<>NEW.status OR OLD.content<>NEW.content)",
         drop.format(where=f"source_card IN ({origin}) OR target_card IN ({origin})")),
        ("case", "AFTER DELETE ON practice_cases", "DELETE FROM mel_sources WHERE case_id=OLD.id;"),
        ("record", "AFTER DELETE ON study_facts", "DELETE FROM mkl_relations WHERE seq=OLD.seq;"),
        ("retire", "AFTER DELETE ON messages", "DELETE FROM mkl_receipts WHERE message_id=OLD.id; "
         "DELETE FROM mel_sources WHERE case_id IN (SELECT id FROM practice_cases WHERE message_id=OLD.id);"),
        ("replace", "AFTER UPDATE OF content,status ON messages WHEN OLD.status='completed' "
                    "AND (OLD.status<>NEW.status OR OLD.content<>NEW.content)",
         "DELETE FROM mkl_receipts WHERE message_id=OLD.id;"),
        ("depart", "AFTER UPDATE OF region_id ON nodes WHEN OLD.region_id<>NEW.region_id",
         "DELETE FROM mkl_receipts WHERE node_id=OLD.id;"),
        ("node", "AFTER DELETE ON nodes", "DELETE FROM mkl_receipts WHERE node_id=OLD.id;"),
        ("region", "AFTER DELETE ON regions", "DELETE FROM mkl_receipts WHERE region_id=OLD.id;"),
    ):
        run(f"CREATE TRIGGER IF NOT EXISTS mn_language_{key}_v1 {action} BEGIN {sql} END")
