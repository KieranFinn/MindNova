"""从模型的回复里取出 JSON。纯函数。

模型写的 JSON 常有小毛病：前面加句客套话、包一层代码块、字符串里直接换行、
中文里夹着没转义的英文引号、末尾多个逗号。意思是完整的，就修好再用，不让人白等、白花钱；
写到一半断掉的不修，不拿半截内容充数。
"""

import json
import re
from typing import Any


def read_object(text: str) -> dict[str, Any] | None:
    start = text.find("{")
    if start < 0:
        return None
    for candidate in (text[start:], _repair(text[start:])):
        try:
            value, _ = json.JSONDecoder(strict=False).raw_decode(candidate)
        except (ValueError, RecursionError):
            continue
        return value if isinstance(value, dict) and _usable(value) else None
    return None


def _usable(value: object, depth: int = 0) -> bool:
    """这些任务最多用到几层列表。隔离极深结构、孤立代理码和非有限数值。"""
    if depth > 48:
        return False
    if isinstance(value, dict):
        return all(_usable(k, depth + 1) and _usable(v, depth + 1) for k, v in value.items())
    if isinstance(value, list):
        return all(_usable(v, depth + 1) for v in value)
    if isinstance(value, str):
        return not re.search(r"[\ud800-\udfff]", value)
    return not isinstance(value, float) or float("-inf") < value < float("inf")


def _repair(text: str) -> str:
    result: list[str] = []
    in_string = False
    index = 0
    while index < len(text):
        char = text[index]
        if in_string and char == "\\":
            # 仅补齐 JSON 不认识的反斜杠。保留合法转义、合法 Unicode 和不完整的尾部。
            if index + 1 < len(text) and text[index + 1] not in '"\\/bfnrtu':
                result.append("\\")
            result.append(text[index:index + 2])
            index += 2
            continue
        if char == '"':
            if in_string and not _ends_string(text, index + 1):
                result.append('\\"')
                index += 1
                continue
            in_string = not in_string
        if not in_string and char == "," and _TRAILING.match(text, index + 1):
            index += 1
            continue
        result.append(char)
        index += 1
    return "".join(result)


_TRAILING = re.compile(r"\s*[}\]]")
_END = re.compile(r'\s*(?::|[}\]]|,\s*["{\[}\]\d\-tfn]|$)')


def _ends_string(text: str, after: int) -> bool:
    """后面接着的是 JSON 的结构，这个引号才是结尾；否则它是正文里的引号。"""
    return _END.match(text, after) is not None
