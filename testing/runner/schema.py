"""案例和报告的格式检查。只实现用得到的那部分 JSON Schema，不为它多装一个包。"""

import json
import re
from pathlib import Path
from typing import Any

SCHEMAS = Path(__file__).resolve().parents[1] / "schemas"
_TYPES: dict[str, type | tuple[type, ...]] = {
    "object": dict, "array": list, "string": str, "integer": int, "number": (int, float), "boolean": bool, "null": type(None),
}
_NOTES = {"$schema", "$defs", "title", "description"}
_KNOWN = _NOTES | {
    "$ref", "type", "const", "enum", "required", "properties", "additionalProperties", "items", "minItems", "pattern", "minimum", "maximum",
}


class BadSchema(ValueError):
    """格式文件自己写错了，或用了这里没实现的约束。悄悄略过等于没检查。"""


def load(name: str) -> dict[str, Any]:
    return json.loads((SCHEMAS / name).read_text(encoding="utf-8"))


def problems(value: Any, schema: dict[str, Any], root: dict[str, Any] | None = None, at: str = "$") -> list[str]:
    """不合格式的地方，一条一句，带着位置。全都合格就是空的。"""
    root = root or schema
    if unknown := schema.keys() - _KNOWN:
        raise BadSchema(f"{at} 用了还没实现的约束：{'、'.join(sorted(unknown))}")
    if ref := schema.get("$ref"):
        return problems(value, root["$defs"][ref.removeprefix("#/$defs/")], root, at)

    found: list[str] = []
    if "const" in schema and value != schema["const"]:
        found.append(f"{at} 应为 {schema['const']!r}")
    if "enum" in schema and value not in schema["enum"]:
        found.append(f"{at} 只能是 {schema['enum']}")
    wanted = schema.get("type")
    if wanted:
        names = [wanted] if isinstance(wanted, str) else wanted
        # True 也是 int，要分开
        if not any(isinstance(value, _TYPES[name]) and not (isinstance(value, bool) and name in ("integer", "number")) for name in names):
            return [*found, f"{at} 应该是 {'或'.join(names)}"]
    if isinstance(value, dict):
        fields = schema.get("properties", {})
        found += [f"{at} 缺少 {key}" for key in schema.get("required", []) if key not in value]
        for key, item in value.items():
            if key in fields:
                found += problems(item, fields[key], root, f"{at}.{key}")
            elif schema.get("additionalProperties") is False:
                found.append(f"{at} 有不认识的字段 {key}")
            elif isinstance(schema.get("additionalProperties"), dict):
                found += problems(item, schema["additionalProperties"], root, f"{at}.{key}")
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0):
            found.append(f"{at} 至少要有 {schema['minItems']} 项")
        for index, item in enumerate(value):
            found += problems(item, schema.get("items", {}), root, f"{at}[{index}]")
    if isinstance(value, str) and "pattern" in schema and not re.search(schema["pattern"], value):
        found.append(f"{at} 不符合 {schema['pattern']}")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if value < schema.get("minimum", value):
            found.append(f"{at} 不能小于 {schema['minimum']}")
        if value > schema.get("maximum", value):
            found.append(f"{at} 不能大于 {schema['maximum']}")
    return found
