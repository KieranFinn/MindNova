"""已提交的学习事实。保留时序、作者、出处和版本，评价逻辑由各读者维护。"""
from dataclasses import dataclass
from datetime import datetime
from typing import NamedTuple, Protocol


class LearningSignal(NamedTuple):
    concept: str
    observation: str
    change: str = ""


@dataclass(frozen=True)
class StudyFact:
    seq: int
    at: datetime
    region_id: str
    node_id: str
    message_id: str
    source_revision: str
    kind: str
    subject_id: str
    version: int
    operation_id: str
    actor: str
    evidence: dict
    schema_version: int = 1
    mode: str = "live"


@dataclass(frozen=True)
class StudyChoice:
    focus: str | None = None
    omitted: tuple[int, ...] = ()
    skip: bool = False
    cutoff: int | None = None


@dataclass(frozen=True)
class StudyPolicy:
    region_id: str
    chat: bool
    receiver: str = ""
    has_study: bool = False


class StudyStore(Protocol):
    async def chat_sources(self, region_id: str, node_id: str, seqs: set[int]) -> dict[int, StudyFact]: ...
    async def begin(self, region_id: str, node_id: str, question_id: str) -> int: ...
    async def boundary(self, region_id: str, node_id: str, question_id: str) -> int | None: ...
    async def policy(self, region_id: str, receiver: str, node_id: str | None = None) -> StudyPolicy: ...
    async def preferences(self, region_id: str, receiver: str, chat: bool | None) -> None: ...

    async def record(
        self, *, region_id: str, node_id: str, message_id: str, source_revision: str, kind: str,
        subject_id: str, version: int, operation_id: str, evidence: dict, actor: str = "user",
    ) -> int: ...

    async def recent(
        self, region_id: str, *, node_id: str | None = None, limit: int = 500, before: int | None = None,
        after: int = 0, kinds: tuple[str, ...] = (), subject_id: str | None = None,
    ) -> list[StudyFact]: ...

    async def watermark(self, region_id: str) -> int: ...

    async def by_seq(self, region_id: str, seq: int, *, for_chat: bool = False) -> StudyFact | None: ...


# 回放锚点单独存放，只保留类型，撤回或删掉材料不会从此处恢复题干和参数。
LABELS = {
    "practice.created": "生成练习", "practice.answered": "作答", "practice.hint": "查看提示",
    "practice.disputed": "标记存疑", "practice.case": "查看案例", "practice.revealed": "查看解析",
    "figure.predicted": "验证预测", "figure.created": "生成图解", "figure.experiment": "调整参数", "figure.revision": "更新图解",
    "figure.case": "切换案例", "figure.checkpoint": "保存现场",
    "card.related": "关联知识", "card.unlinked": "撤销知识关联",
    "card.revised": "修订知识卡", "card.accepted": "采纳知识卡", "card.restored": "恢复知识卡",
    "card.locked": "更新卡片保护", "chat.sent": "提出问题",
}


def caption(kind: str, evidence: dict) -> str:
    label = LABELS.get(kind, "学习记录")
    if kind.startswith("practice.") and type(evidence.get("number")) is int:
        index = evidence["number"]
        label = f"{label} · 第 {index} 题"
        if kind == "practice.answered":
            label += " · " + ("答对" if evidence.get("choice") == evidence.get("correct") else "待辨析")
    return label
