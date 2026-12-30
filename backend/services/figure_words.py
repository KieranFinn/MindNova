"""图解修补共用的文字整理。"""
import re
from collections import Counter

from domain.scene_spec import _FORBIDDEN

BAD = (ValueError, TypeError, KeyError, IndexError, ArithmeticError, RecursionError, AttributeError)
Fixes = Counter


def words(value: object, limit: int, fallback: str = "") -> str:
    """去掉标签、链接和控制字符，过长就截短。小于号后面留空格，免得被当成标签。"""
    if type(value) in (int, float):
        value = str(value)
    if not isinstance(value, str):
        return fallback
    value = re.sub(r"<(?=[a-zA-Z/!])", "< ", value)
    return " ".join(_FORBIDDEN.sub(" ", value).split())[:limit].strip() or fallback


def rows(value: object) -> list:
    return value if isinstance(value, list) else []
