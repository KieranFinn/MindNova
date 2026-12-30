"""节点整理的附加结果。模型辨别意图，程序决定哪两轮有资格分离。"""
from dataclasses import dataclass, replace

from domain.intent import INVALID
from domain.node import TITLE_LIMIT
from domain.node_digest import clean


@dataclass(frozen=True)
class Drift:
    baseline: str = ""
    rounds: int = 0
    direction: str = ""
    first: str = ""
    second: str = ""
    first_ref: str = ""
    second_ref: str = ""
    hidden: bool = False
    restored: str = ""

    def clear(self):
        return Drift(self.baseline, self.rounds)

    @property
    def watching(self) -> bool:
        return bool(self.first and not self.second)

    @classmethod
    def load(cls, raw):
        item = cls(**raw)
        if type(item.rounds) is not int or item.rounds < 0 or type(item.hidden) is not bool:
            raise ValueError
        for field, n in ((item.baseline, 100), (item.direction, TITLE_LIMIT), (item.first, 64),
                         (item.second, 64), (item.first_ref, 32), (item.second_ref, 32), (item.restored, 64)):
            if not isinstance(field, str) or field and clean(field, n) != field:
                raise ValueError
        if (bool(item.first) != bool(item.direction) or bool(item.first) != bool(item.first_ref)
                or (item.hidden or item.restored or item.second_ref) and not item.second
                or INVALID.search(item.direction) or item.second and (not item.first or item.first == item.second)):
            raise ValueError
        return item

    def observe(self, reply: dict, answer: str, question: str, ref: str) -> tuple["Drift", bool]:
        """返回是否能写入主线。旧模型没有 drift 时仍能更新原有笔记。"""
        state = replace(self, rounds=self.rounds + 1)
        kind = reply.get("drift", "主线")
        # 已确认的两轮在下一次基线更新前保持原样，继续正常整理主线。
        if self.second:
            return state, kind == "主线"
        if kind in ("闲聊", "不确定"):
            return state, False
        if kind == "主线":
            return state.clear(), True
        if kind not in ("偏移", "同向偏移") or not self.baseline:
            return state, False
        cue = reply.get("cue")
        if not isinstance(cue, str) or not cue.strip() or cue not in question:
            return state, False
        if kind == "同向偏移":
            if not state.first or state.second or answer == state.first:
                return state, False
            return replace(state, second=answer, second_ref=ref), False
        try:
            direction = clean(reply.get("direction"), TITLE_LIMIT)
        except ValueError:
            return state, False
        if INVALID.search(direction):
            return state, False
        return replace(state, direction=direction, first=answer, first_ref=ref, second=""), False
