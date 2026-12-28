"""外部研究只在独立表中保存，不伪造本机问答、模型小票、作答或回放步骤。"""
from sqlalchemy import Column, DateTime, Integer, String, Text, UniqueConstraint

from infra.schema import Base


class DBResearch(Base):
    __tablename__ = "research_streams"
    id = Column(String, primary_key=True)
    origin = Column(String, unique=True, nullable=False)
    header = Column(Text, nullable=False)
    topics = Column(Text, nullable=False)
    title = Column(String, nullable=False)
    revision = Column(Integer, nullable=False)
    head = Column(String)
    total = Column(Integer, nullable=False)
    links = Column(Integer, nullable=False)
    updated_at = Column(DateTime, nullable=False)


class DBBatch(Base):
    __tablename__ = "research_batches"
    __table_args__ = (UniqueConstraint("stream", "batch_id"),)
    stream = Column(String, primary_key=True)
    revision = Column(Integer, primary_key=True)
    batch_id = Column(String, nullable=False)
    content = Column(Text, nullable=False)
    topics = Column(Text, nullable=False)
    mode = Column(String, nullable=False)
    receipt = Column(String, nullable=False)
    author = Column(String, nullable=False)
    total = Column(Integer, nullable=False)
    links = Column(Integer, nullable=False)
    added = Column(Integer, nullable=False)
    applied_at = Column(DateTime, nullable=False)


class DBReceipt(Base):
    __tablename__ = "research_receipts"
    author = Column(String, primary_key=True)
    request_id = Column(String, primary_key=True)
    stream = Column(String, nullable=False, index=True)
    signature = Column(String, nullable=False)
    result = Column(Text, nullable=False)


class DBConnection(Base):
    __tablename__ = "research_connections"
    id = Column(String, primary_key=True)
    stream = Column(String, nullable=False, index=True)
    alias = Column(String, nullable=False)
    client = Column(String, nullable=False)
    permissions = Column(String, nullable=False)
    state = Column(String, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    pairing = Column(String)
    pair_until = Column(DateTime)
    secret = Column(String, unique=True)
    version = Column(Integer, nullable=False)
