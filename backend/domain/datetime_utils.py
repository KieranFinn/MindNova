from datetime import datetime, timezone


def utc_now() -> datetime:
    """返回带 UTC 时区的当前时间。"""
    return datetime.now(timezone.utc)


def naive_utc(value: datetime) -> datetime:
    """数据库读回来的时间不带时区，刚建的带；统一成不带的，才能比较先后。"""
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value
