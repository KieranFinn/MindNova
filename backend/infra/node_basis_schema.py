"""每个节点一份整理结果，分叉时单独冻结来源。任务表只留尚未完成的本机工作。"""
from sqlalchemy import Column, Integer, String, Text

from infra.schema import Base


class DBBasis(Base):
    __tablename__ = "node_basis"
    node_id = Column(String, primary_key=True)
    origin = Column(Text, nullable=True)
    seq = Column(Integer, nullable=False, default=0)
    data = Column(Text, nullable=True)


class DBBasisPoint(Base):
    """旧分叉只需当时的短笔记。连续整理时每轮只追加本次来源的校验值。"""
    __tablename__ = "node_basis_points"
    node_id = Column(String, primary_key=True)
    seq = Column(Integer, primary_key=True)
    message_id = Column(String, nullable=False)
    data = Column(Text, nullable=False)
    start = Column(Integer, nullable=False)
    refs = Column(Text, nullable=False)
    proof = Column(String, nullable=False)


class DBBranchNote(Base):
    __tablename__ = "node_branch_notes"
    key = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    message_id = Column(String, nullable=False)
    receiver = Column(String, nullable=False)
    background = Column(Text, nullable=False)


class DBReview(Base):
    __tablename__ = "node_pending_reviews"
    node_id = Column(String, primary_key=True)
    message_id = Column(String, primary_key=True)
    seq = Column(Integer, nullable=False)
    stamp = Column(String, nullable=False)
    plan = Column(Text, nullable=False)


def ensure_basis(conn):
    conn.exec_driver_sql("DELETE FROM node_basis WHERE node_id NOT IN (SELECT id FROM nodes)")
    for table in ("node_branch_notes", "node_pending_reviews", "node_basis_points"):
        conn.exec_driver_sql(f"""
            DELETE FROM {table} WHERE NOT EXISTS (
                SELECT 1 FROM messages m JOIN nodes n ON n.id = m.node_id
                WHERE {table}.message_id=m.id AND {table}.node_id=m.node_id
                    AND m.role='assistant' AND m.status='completed')
        """)
