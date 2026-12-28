"""共享元数据。练习随回答删除，灵感胶囊移入区域时仍沿用原节点和回答的编号。"""
from sqlalchemy import Column, DateTime, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import declarative_base

Base = declarative_base()


class DBPractice(Base):
    __tablename__ = "answer_practices"
    __table_args__ = (UniqueConstraint("message_id", "source_revision", "number", name="uq_practice_set"),)
    id = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    message_id = Column(String, nullable=False)
    source_revision = Column(String(16), nullable=False)
    number = Column(Integer, nullable=False)
    title = Column(String, nullable=False)
    revision = Column(Integer, nullable=False)
    items = Column(Text, nullable=False)
    rounds = Column(Text, nullable=False)
    cursor = Column(Integer, nullable=False)


class DBPracticeCase(Base):
    """一道题可对应多个框架。同一图上的独立案例只存路径和现场，不复制几何与公式。"""
    __tablename__ = "practice_cases"
    __table_args__ = (UniqueConstraint("practice_id", "question", "figure_id", "framework", name="uq_practice_case"),)
    id = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    message_id = Column(String, nullable=False, index=True)
    practice_id = Column(String, nullable=False)
    question = Column(Integer, nullable=False)
    figure_id = Column(String, nullable=False, index=True)
    framework = Column(String(32), nullable=False)
    walk = Column(Text, nullable=False)
    targets = Column(Text, nullable=False)
    priority = Column(Integer, nullable=False)
    from_case = Column(String, nullable=True)
    state = Column(Text, nullable=False)
    revision = Column(Integer, nullable=False)


class DBStudy(Base):
    """锚点是 region_steps 已分配的顺序。临时通知和操作回执都不参与排序。"""
    __tablename__ = "study_facts"
    __table_args__ = (
        UniqueConstraint("region_id", "node_id", "kind", "subject_id", "operation_id", name="uq_study_action"),
        Index("ix_study_scope", "region_id", "node_id", "seq"),
        Index("ix_study_region_seq", "region_id", "seq"),
        Index("ix_study_disputed", "kind", "subject_id", "question_id"),
    )
    seq = Column(Integer, primary_key=True, autoincrement=False)
    region_id = Column(String, nullable=False)
    node_id = Column(String, nullable=False, index=True)
    message_id = Column(String, nullable=False, index=True)
    source_revision = Column(String(16), nullable=False)
    adoption = Column(Integer, nullable=False)
    kind = Column(String(48), nullable=False)
    actor = Column(String(16), nullable=False)
    subject_id = Column(String, nullable=False)
    version = Column(Integer, nullable=False)
    question_id = Column(String)
    operation_id = Column(String, nullable=False)
    schema_version = Column(Integer, nullable=False)
    label = Column(String, nullable=False)
    hint = Column(String, nullable=False)
    evidence = Column(Text, nullable=False)


class DBMaintenance(Base):
    """本地待办按作用域与来源合并。消息正文和连接密钥不入队。"""
    __tablename__ = "local_work"
    __table_args__ = (Index("ix_work_pick", "state", "priority", "created_at"),)
    key = Column(String, primary_key=True)
    kind = Column(String(32), nullable=False)
    node_id = Column(String, nullable=False, index=True)
    region_id = Column(String, nullable=False)
    message_id = Column(String, nullable=False, index=True)
    revision = Column(String, nullable=False)
    priority = Column(Integer, nullable=False)
    state = Column(String, nullable=False)
    attempts = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, nullable=False)


class DBStudyPolicy(Base):
    """对话学习资料只授权给选定的区域和当前模型设置版本。"""
    __tablename__ = "study_preferences"
    region_id = Column(String, primary_key=True)
    chat_version = Column(String, nullable=True)
    suggest_cards = Column(Integer, nullable=False, default=0)


class DBCardEdition(Base):
    """原知识卡是当前正式内容的投影。只在首次变更时归档初版。"""
    __tablename__ = "card_editions"
    card_id = Column(String, primary_key=True)
    version = Column(Integer, primary_key=True)
    content = Column(Text, nullable=False)
    created_at = Column(DateTime, nullable=False)
    seq = Column(Integer, nullable=False)
    locked = Column(Integer, nullable=False)
    origin = Column(String, nullable=False)


class DBCardDraft(Base):
    """候选只在本人来源节点可见，拒绝后保留不含正文的去重标记。"""
    __tablename__ = "card_proposals"
    id = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    region_id = Column(String, nullable=False)
    message_id = Column(String, nullable=False, index=True)
    source_revision = Column(String, nullable=False)
    content = Column(Text, nullable=False)
    kind = Column(String, nullable=False)
    target_id = Column(String, nullable=True, index=True)
    target_version = Column(Integer, nullable=True)
    state = Column(String, nullable=False)
    created_at = Column(DateTime, nullable=False)
