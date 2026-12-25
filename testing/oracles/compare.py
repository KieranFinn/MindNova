"""逐项对照，指出第一处不一样在哪。"""

import math
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Mismatch:
    check: str
    path: str
    expected: Any
    actual: Any

    def __str__(self) -> str:
        return f"[{self.check}] {self.path}：应为 {self.expected!r}，实际 {self.actual!r}"


class Say:
    """期望值不是一个定值时，用一句话和一个判断来说。"""

    def __init__(self, text: str, test: Any):
        self.text = text
        self.test = test

    def __repr__(self) -> str:
        return self.text


NONEMPTY = Say("不为空", bool)


def differences(check: str, expected: Any, actual: Any, path: str = "") -> list[Mismatch]:
    if isinstance(expected, Say):
        return [] if expected.test(actual) else [Mismatch(check, path or "整体", expected, actual)]
    if isinstance(expected, dict) and isinstance(actual, dict):
        found: list[Mismatch] = []
        for key in sorted(expected.keys() | actual.keys(), key=str):
            at = f"{path}.{key}" if path else str(key)
            if key not in actual:
                found.append(Mismatch(check, at, expected[key], "没有"))
            elif key not in expected:
                found.append(Mismatch(check, at, "没有", actual[key]))
            else:
                found += differences(check, expected[key], actual[key], at)
        return found
    if isinstance(expected, list) and isinstance(actual, list):
        found = [] if len(expected) == len(actual) else [Mismatch(check, f"{path} 的个数", len(expected), len(actual))]
        for index, (left, right) in enumerate(zip(expected, actual)):
            found += differences(check, left, right, f"{path}[{index}]")
        return found
    if isinstance(expected, float) and isinstance(actual, (int, float)):
        return [] if math.isclose(expected, actual, abs_tol=0.02) else [Mismatch(check, path, expected, actual)]
    return [] if expected == actual and type(expected) is type(actual) else [Mismatch(check, path or "整体", expected, actual)]
