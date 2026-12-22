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
        except json.JSONDecodeError:
            continue
        return value if isinstance(value, dict) else None
    return None


def _repair(text: str) -> str:
    result: list[str] = []
    in_string = False
    index = 0
    while index < len(text):
        char = text[index]
        if in_string and char == "\\":
            result.append(text[index:index + 2])
            index += 2
            continue
        if char == '"':
            if in_string and not _ends_string(text, index + 1):
                result.append('\\"')
                index += 1
                continue
            in_string = not in_string
        if not in_string and char == "," and re.match(r"\s*[}\]]", text[index + 1:]):
            index += 1
            continue
        result.append(char)
        index += 1
    return "".join(result)


def _ends_string(text: str, after: int) -> bool:
    """后面接着的是 JSON 的结构，这个引号才是结尾；否则它是正文里的引号。"""
    return re.match(r'\s*(?::|[}\]]|,\s*["{\[}\]\d\-tfn]|$)', text[after:]) is not None
