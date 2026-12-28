"""在回答中按源位置识别独立围栏。模型上下文、摘要和证据共用同一组范围。"""

import re
from dataclasses import dataclass, replace
from typing import Iterator

from domain.message import Message

_LINES = re.compile(r"[^\r\n]*(?:\r\n?|\n|$)")
_FENCE = re.compile(r" {0,3}(`{3,}|~{3,})(.*)")
MAX_FIGURES = 8
# 旧回答正文与附加图占 0–15。单击生成仅用一个固定位置，数据库唯一约束保证同一回答不重复出图。
ANSWER_SLOT = MAX_FIGURES * 2
# 同一回答下的其他视角有独立的图和版本，不重占旧消息的槽位。
LAST_ANSWER_SLOT = ANSWER_SLOT + 4
MAX_BYTES = 16_384


@dataclass(frozen=True)
class Block:
    slot: int
    start: int
    end: int
    body: str | None


class FenceLines:
    """流式预览与最终落盘使用同一套起止判断，普通代码围栏里的示例不可执行。"""
    marker = ""
    target = False

    def advance(self, line: str) -> str:
        match = _FENCE.fullmatch(line.rstrip("\r\n"))
        if match:
            fence, info = match.groups()
            info = info.strip(" \t")
            if not self.marker:
                if fence[0] == "`" and "`" in info:
                    return ""
                self.marker = fence
                self.target = fence[0] == "`" and info.lower() == "mindnova"
                if self.target:
                    return "open"
            elif fence[0] == self.marker[0] and len(fence) >= len(self.marker) and not info:
                self.marker = ""
                if self.target:
                    self.target = False
                    return "close"
        return ""


def limited_body(content: str) -> str | None:
    body = content.strip()
    if len(body) > MAX_BYTES or len(body.encode("utf-8")) > MAX_BYTES:
        return None
    return body


def blocks(text: str) -> Iterator[Block]:
    """先分槽再检查 JSON。缺失结束符、超长和非法块都不改变别的图的编号。"""
    if "```" not in text or "mindnova" not in text.lower():
        return
    lines = FenceLines()
    slot = start = content = 0
    for line in _LINES.finditer(text):
        result = lines.advance(line.group())
        if result == "open":
            start, content = line.span()
        elif result == "close":
            body = limited_body(text[content:line.start()])
            yield Block(slot, start, line.start() + len(line.group().rstrip("\r\n")), body)
            slot += 1
    if lines.target:
        yield Block(slot, start, len(text), None)


def prose(text: str, *, preserve_offsets: bool = False) -> str:
    """历史回答里的实现细节留在本机。用于定位证据时，空白填充保证字符序号不变。"""
    parts = []
    pos = 0
    for piece in blocks(text):
        parts.append(text[pos:piece.start])
        parts.append("\n" + " " * (piece.end - piece.start - 2) + "\n" if preserve_offsets else "〔交互图示〕")
        pos = piece.end
    if not parts:
        return text
    return "".join([*parts, text[pos:]])


def excerpt(message: Message, start: int, end: int) -> str:
    """先按完整回答识别图示，再截取选中的原文字段。截断在围栏内部也不外发脚本。"""
    if message.role != "assistant":
        return message.content[start:end]
    return prose(message.content, preserve_offsets=True)[start:end].strip()


def for_context(message: Message) -> Message:
    if message.role != "assistant" or "```" not in message.content:
        return message
    return replace(message, content=prose(message.content))
