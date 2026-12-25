"""估算一段文字占多少 token。不联网，也不用装模型自己的分词表，所以只是估算。"""

from typing import Protocol

from domain.message import LLMMessage


class TokenEstimator(Protocol):
    def estimate(self, text: str) -> int: ...

    def estimate_messages(self, messages: list[LLMMessage]) -> int: ...


class CharTokenEstimator:
    def estimate(self, text: str) -> int:
        if not text:
            return 0
        total = 0.0
        for ch in text:
            if "\u4e00" <= ch <= "\u9fff" or "\u3040" <= ch <= "\u309f" or "\u30a0" <= ch <= "\u30ff" or "\uac00" <= ch <= "\ud7af":
                total += 1.0
            elif ch.isascii() and (ch.isalnum() or ch.isspace()):
                total += 0.25
            else:
                total += 0.5
        return max(1, int(total))

    def estimate_messages(self, messages: list[LLMMessage]) -> int:
        return sum(self.estimate(message["content"]) + 3 for message in messages)
