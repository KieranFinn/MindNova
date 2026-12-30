"""区域内容按所属记录估算。文件大小只在共享数据库层统计。"""
from dataclasses import dataclass


@dataclass(frozen=True)
class RegionUsage:
    id: str
    name: str
    bytes: int
    nodes: int
    messages: int
    revision: str
    busy: bool
    linked: bool


@dataclass(frozen=True)
class StorageUsage:
    regions: list[RegionUsage]
    region_bytes: int
    database_bytes: int
    journal_bytes: int
    allocated_bytes: int | None
    reusable_bytes: int
    model_bytes: int | None
    backup_bytes: int | None
