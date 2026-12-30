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


def closed_suggestions(text: str) -> dict:
    """仅用于明确因长度终止的意图输出。逐个解码已闭合的字段和方向，不补引号或括号。"""
    decoder = json.JSONDecoder()
    result, seen = {}, set()

    def skip(index):
        while index < len(text) and text[index] in " \t\r\n":
            index += 1
        return index

    pos = skip(0)
    if not text.startswith("{", pos):
        return {}
    try:
        while True:
            key, pos = decoder.raw_decode(text, skip(pos + 1))
            if not isinstance(key, str) or key in seen:
                return {}
            seen.add(key)
            pos = skip(pos)
            if not text.startswith(":", pos):
                break
            pos = skip(pos + 1)
            if key == "branches" and text.startswith("[", pos):
                rows = []
                pos = skip(pos + 1)
                while not text.startswith("]", pos):
                    row, pos = decoder.raw_decode(text, pos)
                    if isinstance(row, dict) and _usable(row):
                        rows.append(row)
                        result[key] = rows
                    pos = skip(pos)
                    if not text.startswith(",", pos):
                        break
                    pos = skip(pos + 1)
                if not text.startswith("]", pos):
                    break
                pos += 1
            else:
                value, pos = decoder.raw_decode(text, pos)
                if key in ("completion", "first") and isinstance(value, str) and value.strip() and _usable(value):
                    result[key] = value
            pos = skip(pos)
            if not text.startswith(",", pos):
                break
    except (ValueError, RecursionError):
        pass  # 只保留出错前独立解码成功的建议。摘要、继承背景等一律不恢复。
    return result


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
