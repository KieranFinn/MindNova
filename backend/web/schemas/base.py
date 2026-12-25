"""所有接口格式共用的几样：驼峰字段名、带时区的时间、界面起的编号。"""

from datetime import datetime, timezone
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer
from pydantic.alias_generators import to_camel


def _utc_text(value: datetime) -> str:
    """SQLite 读回来的时间没有时区，直接给浏览器会被当成本地时间，差出几个小时。"""
    aware = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return aware.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


UtcTime = Annotated[datetime, PlainSerializer(_utc_text, return_type=str)]


class ApiModel(BaseModel):
    model_config = ConfigDict(from_attributes=True, alias_generator=to_camel, populate_by_name=True)


# 界面点下去就先画出来，后台再建，所以编号由界面起。只收标准写法的 UUID；不给就由后台起
UUID_TEXT = r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"
NewId = Annotated[str | None, Field(pattern=UUID_TEXT)]
KnownId = Annotated[str, Field(min_length=1, max_length=64)]


class PaidRequest(ApiModel):
    """会花钱的请求都可以带上界面起的编号：断了线再问一次，同一个编号不会重做。"""

    request_id: NewId = None
