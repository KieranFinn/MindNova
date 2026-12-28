"""模型到底看到了什么：拿真正发出去的内容，和这条路上本来该看到的逐句对照。"""

import re
from typing import Any

from testing.oracles.compare import Mismatch
from testing.oracles.world import World

# 埋在合成内容里的记号，例如 ALLOW_ROOT1、DENY_SIBLING。在哪出现过、不该在哪出现，一查就知道
CANARY = re.compile(r"\b[A-Z]{3,}_[A-Z0-9_]*[A-Z0-9]\b")


def canaries(*texts: str) -> set[str]:
    return {mark for text in texts for mark in CANARY.findall(text)}


# 本测试器的合成回答采用无缩进的单行 JSON。对照时独立遮去助手图示，
# 仍然逐字核对其它正文、所有提问、位置和标记，不能把应用自己的解析器拿来当答案。
_FIGURE = re.compile(r"(?m)^```mindnova\r?\n[^\r\n]*\r?\n```(?=\r?$)")


def expected_text(role: str, text: str) -> str:
    return _FIGURE.sub("〔交互图示〕", text) if role == "assistant" else text


def allowed(world: World, node: str, question: str) -> list[tuple[str, str]]:
    """（谁说的，消息名字），按先后。只算到这一问为止，后来才聊的看不到。"""
    asked = next(item["seq"] for item in world.messages[node] if item["id"] == question)
    seen = []
    for source, last in [*world.visible(node), (node, asked - 1)]:
        complete = [m for m in world.messages.get(source, []) if m["status"] == "completed" and m["seq"] <= last]
        answered = {m["request"] for m in complete if m["role"] == "assistant"}
        seen.extend((m["role"], m["id"]) for m in complete if m["request"] in answered)
    return [*seen, ("user", question)]


def tokens(messages: list[dict[str, str]]) -> int:
    """照设计文档自己估一遍：汉字算 1，英文、数字和空白算四分之一，别的算一半，每条再加 3。"""
    def size(text: str) -> int:
        total = sum(1.0 if "\u4e00" <= ch <= "\u9fff" else 0.25 if ch.isascii() and (ch.isalnum() or ch.isspace()) else 0.5 for ch in text)
        return max(1, int(total)) if text else 0
    return sum(size(item["content"]) + 3 for item in messages)


def check(
    world: World, call: dict[str, Any], node: str, question: str, texts: dict[str, str], openings: list[str], whole: bool, receipt: dict[str, Any] | None = None,
) -> list[Mismatch]:
    """texts 是消息名字对应的原文，openings 是融合摘要的原文。whole 表示内容不多，应当一句不少全带上。receipt 是存下的小票。"""
    expected = allowed(world, node, question)
    said = [(item["role"], item["content"]) for item in call["messages"] if item["role"] != "system"]
    system = [item["content"] for item in call["messages"] if item["role"] == "system"]
    found: list[Mismatch] = []
    right = [(role, expected_text(role, texts[key])) for role, key in expected]
    if whole and said != right:
        index = next((i for i, pair in enumerate(zip(right, said)) if pair[0] != pair[1]), min(len(right), len(said)))
        found.append(Mismatch(
            "context.exact", f"发给模型的第 {index + 1} 条（共应有 {len(right)} 条，实有 {len(said)} 条）",
            expected[index] if index < len(expected) else "没有了", said[index][1][:60] if index < len(said) else "没有了",
        ))
    may = canaries(*(text for _, text in right), *openings)
    got = canaries(*(text for _, text in said), *system)
    if leaked := got - may:
        found.append(Mismatch("context.leak", "不该看到却发出去了", sorted(may), sorted(leaked)))
    if whole and (lost := may - got):
        found.append(Mismatch("context.lost", "该看到却没有带上", sorted(may), sorted(lost)))
    if receipt and receipt.get("used") != (sent := tokens(call["messages"])):
        found.append(Mismatch("context.receipt", "小票上的用量", sent, receipt.get("used")))
    return found
