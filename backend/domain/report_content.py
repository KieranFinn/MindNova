"""校验模型写的区域报告：引用必须真实，结构必须能展示。

原则：不存在的来源不算数；因此没了来源的论断丢掉，不展示给用户；一条真来源都没有，整份作废。
"""

import re
from typing import Any

# 每一节里哪个字段是正文、是否必须有来源
SECTIONS: dict[str, tuple[str, bool]] = {
    "path": ("step", True),
    "patterns": ("title", True),
    "themes": ("title", True),
    "relations": ("description", True),
    "blind_spots": ("title", False),
    "unresolved_questions": ("question", False),
    "next_steps": ("question", False),
}
_EXTRA_FIELDS = {
    "patterns": ("evidence",),
    "themes": ("summary",),
    "relations": ("from", "to"),
    "blind_spots": ("why",),
    "next_steps": ("why",),
}


class InvalidReport(ValueError):
    pass


def clean_report(raw: dict[str, Any], aliases: dict[str, str]) -> dict[str, Any]:
    """返回可以保存的报告：短编号换回真实消息 ID，只留认识的字段。"""
    overview = _text(raw.get("overview"))
    if not overview:
        raise InvalidReport("报告缺少概览")

    result: dict[str, Any] = {"overview": overview}
    cited: list[str] = []
    for section, (main_field, needs_source) in SECTIONS.items():
        items = raw.get(section) or []
        if not isinstance(items, list):
            raise InvalidReport(f"报告的 {section} 不是列表")
        cleaned: list[dict[str, Any]] = []
        for item in items:
            entry = _entry(section, main_field, item, aliases)
            if entry is None or (needs_source and not entry["source_ids"]):
                continue
            cleaned.append(entry)
            cited.extend(entry["source_ids"])
        result[section] = cleaned

    cited.extend(_sources(raw.get("source_ids", []), aliases))
    if not cited:
        raise InvalidReport("报告没有引用任何来源")
    result["source_ids"] = list(dict.fromkeys(cited))
    return result


def _entry(section: str, main_field: str, item: Any, aliases: dict[str, str]) -> dict[str, Any] | None:
    if isinstance(item, str):
        item = {main_field: item}
    if not isinstance(item, dict):
        raise InvalidReport(f"报告的 {section} 里有读不懂的条目")
    main = _text(item.get(main_field))
    if not main:
        return None
    entry: dict[str, Any] = {main_field: main}
    for name in _EXTRA_FIELDS.get(section, ()):
        entry[name] = _text(item.get(name))
    entry["source_ids"] = _sources(item.get("source_ids", []), aliases)
    return entry


def _text(value: Any) -> str:
    """m2 这种编号是给程序看的，混进正文就换成人看得懂的说法。"""
    if not isinstance(value, str):
        return ""
    text = re.sub(r"\s*[（(\[【]\s*m\d+(?:\s*[,，、和]\s*m\d+)*\s*[)）\]】]", "", value)
    return re.sub(r"(?<![A-Za-z0-9])m(\d+)(?![A-Za-z0-9])", r"第 \1 条消息", text).strip()


def _sources(value: Any, aliases: dict[str, str]) -> list[str]:
    """模型常把编号写成 "m1, m2" 或 "[m1]"，这些写法都认；不存在的编号不算来源。"""
    if value is None:
        return []
    items = re.split(r"[,，、\s]+", value) if isinstance(value, str) else value
    if not isinstance(items, list):
        return []
    found: list[str] = []
    for item in items:
        alias = item.strip().strip("[]()").lower() if isinstance(item, str) else ""
        if alias in aliases:
            found.append(aliases[alias])
    return list(dict.fromkeys(found))


def clean_insight(raw: dict[str, Any], aliases: dict[str, str], sides: list[set[str]]) -> dict[str, Any]:
    """新成果要求对照两处可定位的来源。旧成果继续使用原有读取方式。"""
    if raw.get("status") == "insufficient":
        raise InvalidReport("现有材料还不能支持新的联系，没有新增成果")
    insight = raw.get("insight")
    if not isinstance(insight, dict):
        raise InvalidReport("模型没有给出可验证的新发现")
    claims = {}
    for field in ("discovery", "known", "added", "limit", "verify"):
        value = _text(insight.get(field))
        if not value or len(value) > 500:
            raise InvalidReport("模型未能说清已知内容、新发现和验证条件")
        claims[field] = value
    if claims["added"] == claims["known"] or claims["verify"] == claims["added"]:
        raise InvalidReport("这次只复述了已有内容")
    citations = _sources(insight.get("source_ids"), aliases)
    if not all(set(citations) & pair for pair in sides):
        raise InvalidReport("这条发现缺少对照两侧可核对的来源")
    out = clean_report({**raw, "source_ids": insight.get("source_ids")}, aliases)
    for name in SECTIONS:
        out[name] = [item for item in out[name] if item["source_ids"]][:5]
    out["insight"] = {**claims, "source_ids": citations}
    return out
