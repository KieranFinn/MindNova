"""真实区域与私有脉络的单独映射。删除任一侧时只解开关系，不替另一侧做删除决定。"""
from sqlalchemy import Column, Index, Integer, String, Text

from infra.schema import Base


class DBResearchMap(Base):
    __tablename__ = "research_region_maps"
    region_id = Column(String, primary_key=True)
    root_id = Column(String, unique=True, nullable=False)
    stream = Column(String, unique=True, nullable=False)
    revision = Column(Integer, nullable=False)
    request_id = Column(String, unique=True, nullable=False)
    signature = Column(String, nullable=False)
    receipt = Column(Text, nullable=False)


class DBResearchSection(Base):
    __tablename__ = "research_region_sections"
    node_id = Column(String, primary_key=True)
    region_id = Column(String, index=True, nullable=False)
    summary = Column(Text, nullable=False)
    items = Column(Text, nullable=False)


class DBResearchOriginal(Base):
    __tablename__ = "research_region_originals"
    region_id = Column(String, primary_key=True)
    source_key = Column(String, primary_key=True)
    content = Column(Text, nullable=False)


class DBResearchRef(Base):
    __tablename__ = "research_region_refs"
    __table_args__ = (Index("ix_research_section_source", "region_id", "source_key"),)
    node_id = Column(String, primary_key=True)
    ordinal = Column(Integer, primary_key=True)
    region_id = Column(String, nullable=False)
    source_key = Column(String, nullable=False)


def ensure_research_regions(conn):
    run = conn.exec_driver_sql
    # 用户可先把分支拉成独立起点，再删原始根。只在尚存的绑定节点中选新入口，
    # 不误删其原文，也不把私有材料挂到用户新建的普通节点上。
    release = """
        DELETE FROM research_region_sections WHERE node_id=OLD.id AND region_id=OLD.region_id;
        DELETE FROM research_region_maps WHERE root_id=OLD.id AND region_id=OLD.region_id AND NOT EXISTS (
            SELECT 1 FROM research_region_sections p JOIN nodes n ON p.node_id=n.id AND p.region_id=n.region_id
            WHERE p.region_id=OLD.region_id
        );
        UPDATE research_region_maps SET root_id=(
            SELECT n.id FROM research_region_sections p JOIN nodes n ON p.node_id=n.id AND p.region_id=n.region_id
            LEFT JOIN regions r ON r.id=n.region_id WHERE p.region_id=OLD.region_id
            ORDER BY n.id=r.root_node_id DESC, n.depth, n.created_at, n.id LIMIT 1
        ) WHERE root_id=OLD.id AND region_id=OLD.region_id;
    """
    for name, event, sql in (
        ("region", "DELETE ON regions", "DELETE FROM research_region_maps WHERE region_id=OLD.id;"),
        ("stream", "DELETE ON research_streams", "DELETE FROM research_region_maps WHERE stream=OLD.id;"),
        ("node", "DELETE ON nodes", release),
        ("move", "UPDATE OF region_id ON nodes WHEN NEW.region_id<>OLD.region_id", release),
        ("map", "DELETE ON research_region_maps", """
            DELETE FROM research_region_sections WHERE region_id=OLD.region_id;
            DELETE FROM research_region_refs WHERE region_id=OLD.region_id;
            DELETE FROM research_region_originals WHERE region_id=OLD.region_id;
        """),
        ("section", "DELETE ON research_region_sections", """
            DELETE FROM research_region_refs WHERE node_id=OLD.node_id AND region_id=OLD.region_id;
        """),
        ("ref", "DELETE ON research_region_refs", """
            DELETE FROM research_region_originals WHERE region_id=OLD.region_id AND source_key=OLD.source_key
            AND NOT EXISTS (SELECT 1 FROM research_region_refs WHERE region_id=OLD.region_id AND source_key=OLD.source_key);
        """),
    ):
        run(f"CREATE TRIGGER IF NOT EXISTS mn_research_map_{name}_v1 AFTER {event} BEGIN {sql} END")
    # 旧版本可能已删过区域或来源，不按标题重新配对。
    run("""DELETE FROM research_region_maps AS m WHERE
        NOT EXISTS (SELECT 1 FROM research_streams s WHERE s.id=m.stream AND s.revision>=m.revision)
        OR NOT EXISTS (SELECT 1 FROM regions WHERE id=m.region_id)
        OR NOT EXISTS (SELECT 1 FROM nodes WHERE id=m.root_id AND region_id=m.region_id)""")
    run("""DELETE FROM research_region_sections AS p WHERE
        NOT EXISTS (SELECT 1 FROM research_region_maps WHERE region_id=p.region_id)
        OR NOT EXISTS (SELECT 1 FROM nodes WHERE id=p.node_id AND region_id=p.region_id)""")
    run("""DELETE FROM research_region_refs AS r WHERE NOT EXISTS (
        SELECT 1 FROM research_region_sections p WHERE p.node_id=r.node_id AND p.region_id=r.region_id)""")
    run("""DELETE FROM research_region_originals AS o WHERE NOT EXISTS (
        SELECT 1 FROM research_region_refs r WHERE r.region_id=o.region_id AND r.source_key=o.source_key)""")
