"""提问时只比较短基线和问题，不依赖尚未生成的回答。"""
from dataclasses import dataclass

from domain.node_drift import Drift
from services.answer_context import shorten


def local_decision(data: dict) -> dict:
    """把本机分类字段转换为通用笔记约定。API 和旧核心沿用原协议。"""
    if not isinstance(data.get("关系"), str):
        return data
    labels = {"相关":"主线", "寒暄":"闲聊", "待定":"不确定", "无关":"偏移", "延续新题":"同向偏移"}
    return {**data, "drift":labels.get(data["关系"], "不确定")}


@dataclass(frozen=True)
class DriftPrompt:
    state: Drift
    question: str
    window: int

    def request(self, scale=1.0):
        guide = ("判断两句话是否属于同一个话题，回答JSON。关系只能是相关、无关、寒暄或待定。"
                 "如果是要求举例、继续解释、改变条件也算相关。无关时direction提炼新主题。cue从问题2中摘抄关键字。")
        data = "问题1：" + self.state.baseline
        if self.state.watching:
            guide += "与问题1无关且仍在讨论待观察方向时选延续新题。"
            data += "\n待观察方向：" + self.state.direction
        data += "\n问题2：" + shorten(self.question, max(200, int(600 * scale)))
        return {"mode":"drift", "system":guide, "window":min(self.window, 4096), "user":data,
                "watching":self.state.watching}

    def validate(self, result, answer_id):
        if not isinstance(result, dict):
            return None
        result = local_decision(result)
        kind = result.get("drift")
        cue = result.get("cue")
        if kind != "主线" and (not isinstance(cue, str) or not cue.strip() or cue not in self.question or len(cue) > 16):
            return None
        if kind not in ("主线", "偏移", "同向偏移", "闲聊", "不确定"):
            return None
        after, _ = self.state.observe(result, answer_id, self.question, "")
        stage = 2 if after.second == answer_id else 1 if after.first == answer_id else 0
        # 已经有完整的一对时仍复用有效预判，不为同一建议重复亮灯或重做判断。
        if not stage and not self.state.second and kind in ("偏移", "同向偏移"):
            return None
        return stage, {"drift":kind, "cue":cue if stage else "", "direction":after.direction if stage == 1 else ""}
