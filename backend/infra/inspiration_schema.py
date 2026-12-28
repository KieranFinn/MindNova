"""虚影不是节点。这里只登记适用范围和已发生的动作，永远不保存草稿、问题副本或画像。"""
from sqlalchemy import Boolean, Column, DateTime, Index, Integer, String

from infra.schema import Base


class DBInsightPolicy(Base):
    __tablename__ = "insight_preferences"
    region_id = Column(String, primary_key=True)
    observe = Column(Boolean, nullable=False, default=True)
    enabled = Column(Boolean, nullable=False, default=True)


class DBInsightTrace(Base):
    __tablename__ = "insight_traces"
    __table_args__ = (
        Index("ix_insight_scope", "region_id", "node_id", "adoption", "through"),
        Index("ix_insight_source", "message_id"),
    )
    token = Column(String, primary_key=True)
    region_id = Column(String, nullable=False)
    node_id = Column(String, nullable=False)
    adoption = Column(Integer, nullable=False)
    message_id = Column(String, nullable=False)
    scope = Column(String, nullable=False)
    strategy = Column(Integer, nullable=False)
    through = Column(Integer, nullable=False)
    refs = Column(String, nullable=False)
    kind = Column(String, nullable=False)
    hidden = Column(String)
    shown_at = Column(DateTime)
    opened_at = Column(DateTime)
    filled_at = Column(DateTime)
    asked_id = Column(String, unique=True)
    edited = Column(Boolean)
    answer_id = Column(String)
    completed_at = Column(DateTime)
    completed_seq = Column(Integer)


def ensure_inspiration(conn) -> None:
    run = conn.exec_driver_sql
    run("DELETE FROM insight_preferences WHERE region_id NOT IN (SELECT id FROM regions)")
    run("DELETE FROM insight_traces WHERE NOT EXISTS (SELECT 1 FROM nodes n JOIN messages m ON m.node_id=n.id "
        "WHERE n.id=insight_traces.node_id AND n.region_id=insight_traces.region_id AND m.id=insight_traces.message_id "
        "AND m.status='completed') OR (asked_id IS NOT NULL AND asked_id NOT IN (SELECT id FROM messages)) "
        "OR (answer_id IS NOT NULL AND answer_id NOT IN (SELECT id FROM messages))")
    source = "DELETE FROM insight_traces WHERE message_id=OLD.id OR asked_id=OLD.id OR answer_id=OLD.id;"
    for key, event, body in (
        ("region", "AFTER DELETE ON regions", "DELETE FROM insight_preferences WHERE region_id=OLD.id; "
         "DELETE FROM insight_traces WHERE region_id=OLD.id;"),
        ("node", "AFTER DELETE ON nodes", "DELETE FROM insight_traces WHERE node_id=OLD.id;"),
        ("move", "AFTER UPDATE OF region_id ON nodes WHEN OLD.region_id<>NEW.region_id",
         "DELETE FROM insight_traces WHERE node_id=OLD.id;"),
        ("source", "AFTER DELETE ON messages", source),
        ("edit", "AFTER UPDATE OF status,content ON messages WHEN OLD.status='completed' "
         "AND (OLD.status<>NEW.status OR OLD.content<>NEW.content)", source),
        ("basis", "AFTER DELETE ON study_facts",
         "DELETE FROM insight_traces WHERE node_id=OLD.node_id AND instr(refs,','||OLD.seq||',')>0;"),
    ):
        run(f"CREATE TRIGGER IF NOT EXISTS mn_insight_{key}_v1 {event} BEGIN {body} END")
