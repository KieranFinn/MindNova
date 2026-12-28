"""知识单元仅索引来源版本，不复制卡片、原文、模型输出和个人作答。"""
from sqlalchemy import Boolean, Column, Index, Integer, String

from infra.schema import Base


class DBUnitSource(Base):
    __tablename__ = "mkl_sources"
    card_id = Column(String, primary_key=True)
    version = Column(Integer, primary_key=True)
    language = Column(Integer, nullable=False)
    message_id = Column(String, nullable=False, index=True)
    source_revision = Column(String, nullable=False)
    # 保护开关不改变正文。恢复时指向被恢复的那一次正文。
    content_version = Column(Integer, nullable=False)


class DBUnitRelation(Base):
    __tablename__ = "mkl_relations"
    __table_args__ = (
        Index("ix_mkl_outgoing", "region_id", "node_id", "seq"),
        Index("ix_mkl_target", "target_card"),
    )
    seq = Column(Integer, primary_key=True, autoincrement=False)
    language = Column(Integer, nullable=False)
    region_id = Column(String, nullable=False)
    node_id = Column(String, nullable=False)
    source_card = Column(String, nullable=False, index=True)
    source_unit = Column(String, nullable=False)
    source_version = Column(Integer, nullable=False)
    target_card = Column(String, nullable=False)
    target_unit = Column(String, nullable=False)
    target_version = Column(Integer, nullable=False)
    relation = Column(String, nullable=False)
    removed = Column(Boolean, nullable=False)
    origin = Column(String, nullable=False)


class DBCaseSource(Base):
    """案例语义与现场修订分开，旧版只按已有的明确证据定位。"""
    __tablename__ = "mel_sources"
    case_id = Column(String, primary_key=True)
    question_id = Column(String, nullable=False)
    question_version = Column(Integer, nullable=False)
    source_revision = Column(String, nullable=False)
    figure_version = Column(Integer, nullable=False)
    framework = Column(String, nullable=False)
    case_version = Column(Integer, nullable=False)
    mel = Column(Integer, nullable=False)
    mgl = Column(Integer, nullable=False)
    player = Column(Integer, nullable=False)



class DBUnitReceipt(Base):
    """本机摘录的去重游标，不保留原文或用户历史。"""
    __tablename__ = "mkl_receipts"
    message_id = Column(String, primary_key=True)
    source_revision = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    region_id = Column(String, nullable=False, index=True)
    strategy = Column(Integer, nullable=False)
    outcome = Column(String, nullable=False)
