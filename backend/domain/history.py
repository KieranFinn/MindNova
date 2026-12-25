"""区域的演化记录：每个动作记一步，从头按顺序走一遍，就能还原任何一刻的样子。

只记结构和名字，不抄对话正文。原文只有一份，删掉分支时就真的没了，回放里只剩标题。
"""

from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, Literal

StepKind = Literal[
    "start", "rename_region",
    "root", "branch", "abstract", "confirm", "rename", "delete",
    "ask", "knowledge", "forget", "report",
    "move", "tidy",
]


@dataclass(frozen=True)
class Step:
    region_id: str
    kind: StepKind
    at: datetime
    node_id: str | None = None
    data: dict[str, Any] = field(default_factory=dict)
    # 有这个功能之前的步骤没有记录，是按现有内容推算的
    inferred: bool = False
    seq: int = 0


@dataclass(frozen=True)
class StepView:
    """一步，加上它涉及的原文里现在还在的部分：问题、知识或报告概览。"""

    step: Step
    texts: list[str]


@dataclass(frozen=True)
class MessageOutline:
    """一条消息的梗概：提问只带开头一段，回答不带正文，免得整个区域的对话都读出来。"""

    id: str
    node_id: str
    role: str
    status: str
    created_at: datetime
    opening: str = ""


def positions_data(positions: dict[str, tuple[float, float]]) -> dict[str, Any]:
    return {"positions": [{"nodeId": key, "x": x, "y": y} for key, (x, y) in positions.items()]}


def merge_moves(steps: list[Step]) -> list[Step]:
    """连着拖了好几下，回放时算一步，否则时间轴上全是拖动。"""
    result: list[Step] = []
    for step in steps:
        last = result[-1] if result else None
        if step.kind == "move" and last and last.kind == "move":
            moved = {item["nodeId"]: item for item in [*last.data["positions"], *step.data["positions"]]}
            result[-1] = replace(step, data={"positions": list(moved.values())})
        else:
            result.append(step)
    return result
