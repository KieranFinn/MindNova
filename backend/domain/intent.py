"""只约束模型输出的形状。方向、数量、语气和是否安静都由模型决定。"""
import re
from dataclasses import dataclass, replace
from typing import Literal
from uuid import uuid4

from domain.abstraction import Suggestion, title_key
from domain.node import TITLE_LIMIT

Mode = Literal["chat", "branch", "branches"]
# 有数量约束时，远超约定的回复视为异常。不限时仍按单次模型输出预算及字节限制接收。
MAX_CANDIDATES = 24
INVALID = re.compile(r"[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]|</?[a-zA-Z][^>]*>|```|(?:https?|javascript|data):", re.I)


@dataclass(frozen=True)
class Prediction:
    id: str
    completion: str | None = None
    branches: tuple[Suggestion, ...] = ()
    capsule: Suggestion | None = None
    title: str | None = None
    first: str | None = None
    missing: tuple[str, ...] = ()
    study_proof: str | None = None
    output_limited: bool = False


@dataclass(frozen=True)
class Plan:
    """同一来源、同一触发时机才共用一次推理。资源额度不决定功能开关。"""
    with_first: bool = False
    with_directions: bool = False
    limit: int | None = 4
    window: int = 131072
    memory_gb: int = 4
    idle_seconds: int = 300
    automatic: bool = False
    capsule: bool = True


def _line(value: object, limit: int) -> str:
    if not isinstance(value, str) or INVALID.search(value):
        raise ValueError
    value = " ".join(value.split())
    if not value or len(value) > limit or not any(c.isalnum() for c in value):
        raise ValueError
    return value


def _suggestion(value: object) -> Suggestion:
    if not isinstance(value, dict):
        raise ValueError
    return Suggestion(_line(value.get("title"), TITLE_LIMIT), _line(value.get("question"), 240))


def intent_key(text: str) -> str:
    return re.sub(r"[\W_]", "", title_key(text))


def one_question(text: str) -> str:
    return re.split(r"(?<=[？?])\s*(?=\S)", text.lstrip(" :：,，{}[]"), maxsplit=1)[0]


def combined(mode: Mode, data: dict, plan: Plan, *, allow_capsule=False,
             asked: tuple[str, ...] = (), children: tuple[str, ...] = ()) -> Prediction:
    """分别验证各字段，保留同一响应中有效的结果。去重只在本机进行。"""
    parts = [mode] + (["first"] if plan.with_first else []) + (["branches"] if plan.with_directions else [])
    seen = {intent_key(q) for q in asked}
    titles = {intent_key(title) for title in children}
    failed: list[str] = []
    result = Prediction(str(uuid4()))

    def fresh(value: str | None):
        if not value:
            return None
        # 小模型偶尔拼出多句或在句首残留 JSON 标点。只保留一条首问。
        value = one_question(value)
        key = intent_key(value)
        if not key or key in seen or key in titles:
            return None
        seen.add(key)
        return value

    for part in parts:
        try:
            if part == "branches":
                rows = prediction("branches", data, unlimited=plan.limit is None).branches
                keep = []
                for row in rows:
                    title = intent_key(row.title)
                    if not title or title in titles:
                        continue
                    question = fresh(row.question)
                    if question:
                        titles.add(title)
                        keep.append(Suggestion(row.title, question))
                    if len(keep) == plan.limit:
                        break
                result = replace(result, branches=tuple(keep))
            elif part == "first":
                if "first" not in data:
                    raise ValueError
                value = prediction("branch", {"completion": data["first"]})
                result = replace(result, first=fresh(value.completion))
            else:
                value = prediction(mode, data, allow_capsule=allow_capsule)
                result = replace(result, completion=fresh(value.completion), capsule=value.capsule, title=value.title)
        except ValueError:
            failed.append(part)
    if len(failed) == len(parts):
        raise ValueError
    return replace(result, missing=tuple(failed))


def prediction(mode: Mode, data: dict, *, allow_capsule: bool = False, unlimited: bool = False) -> Prediction:
    key = str(uuid4())
    if mode == "branches":
        raw = data.get("branches")
        if not isinstance(raw, list) or (not unlimited and len(raw) > MAX_CANDIDATES):
            raise ValueError
        rows = []
        titles, questions = set(), set()
        for item in raw:
            try:
                row = _suggestion(item)
            except ValueError:
                continue
            title, question = title_key(row.title), title_key(row.question)
            if title and question and title not in titles and question not in questions:
                rows.append(row)
                titles.add(title)
                questions.add(question)
        if raw and not rows:
            raise ValueError
        return Prediction(key, branches=tuple(rows))

    if "completion" not in data:
        raise ValueError
    text = None if data["completion"] is None else _line(data["completion"], 240)
    capsule = None
    if mode == "chat" and allow_capsule and data.get("capsule"):
        try:
            idea = _suggestion(data["capsule"])
            if not text or title_key(text) != title_key(idea.question):
                capsule = idea
        except ValueError:
            pass  # 旁支灵感不影响已经可用的对话补全
    title = None
    if mode == "branch" and data.get("title"):
        try:
            title = _line(data["title"], TITLE_LIMIT)
        except ValueError:
            pass  # 保留用户已经看见的标题和有效的首问
    return Prediction(key, completion=text, capsule=capsule, title=title)
