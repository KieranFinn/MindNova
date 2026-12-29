"""仅校验聊天模型给出的计划。材料不足或模型无法完成时不提供本机样例。"""
import re
from typing import Protocol

from domain.figure_specs import GRAPHS, Spec, normalize
from domain.figures import FigureStore


class IllustrationStore(FigureStore, Protocol):
    async def answer_slots(self, node_id: str, message_id: str) -> dict[int, str]: ...


_NUMBER = re.compile(r"[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?")


def planned(result: Spec, material: str) -> Spec:
    """模型可以直接给场景，也能将学习目标与场景分层。仅吸收约定字段。"""
    if result.get("supported") is False:
        raise ValueError("当前模型没有找到足够依据来绘制这条回答")
    if isinstance(result.get("figure"), dict):
        result = {**{k: v for k, v in result.items() if k in {"goal", "title", "guide", "lesson"}}, **result["figure"]}
    if not result.get("kind") and "objects" in result:
        result = {**result, "kind": "scene"}
    figure = normalize(result)
    if not figure.get("title") and figure.get("goal"):
        figure["title"] = figure["goal"][:80]
    if figure["kind"] in GRAPHS:
        nodes = figure["nodes"]
        connected = {0}
        for _ in nodes:
            for left, right in figure["edges"]:
                if left in connected or right in connected:
                    connected.update((left, right))
        if len(connected) != len(nodes) or len(nodes) != len(set(nodes)):
            raise ValueError("模型给出的结构图包含重复或没有关联的节点")
    elif figure["kind"] == "chart" and not figure.get("logic"):
        numbers = {float(x) for x in _NUMBER.findall(material.replace("−", "-"))}
        if not figure.get("labels") or any(value not in numbers for value in figure["values"]):
            raise ValueError("图表数值无法对应原文")
    return figure
