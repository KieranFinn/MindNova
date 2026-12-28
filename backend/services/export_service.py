from collections import defaultdict
from datetime import datetime

from domain.analysis import BigBangReport, KnowledgeCard
from domain.merge import Merge
from domain.message import Message
from domain.node import Node
from domain.ports import (
    KnowledgeRepository,
    MergeRepository,
    MessageRepository,
    NodeRepository,
    RegionRepository,
    ReportRepository,
)
from domain.region_snapshot import joined_from, tree_order
from services.errors import NotFoundError

_REPORT_SECTIONS = (
    ("path", "走过的路", "step", None),
    ("patterns", "提问习惯", "title", "evidence"),
    ("themes", "主题", "title", "summary"),
    ("relations", "联系", "description", None),
    ("blind_spots", "盲区", "title", "why"),
    ("unresolved_questions", "还没答清的问题", "question", None),
    ("next_steps", "下一个起点", "question", "why"),
)


class ExportService:
    """把一个区域导出成一份能直接读的 Markdown，不依赖本软件也能打开。"""

    def __init__(
        self,
        region_repo: RegionRepository,
        node_repo: NodeRepository,
        message_repo: MessageRepository,
        knowledge_repo: KnowledgeRepository,
        report_repo: ReportRepository,
        merge_repo: MergeRepository,
    ):
        self.region_repo = region_repo
        self.node_repo = node_repo
        self.message_repo = message_repo
        self.knowledge_repo = knowledge_repo
        self.report_repo = report_repo
        self.merge_repo = merge_repo

    async def region_markdown(self, region_id: str) -> tuple[str, str]:
        """返回 (区域名, 正文)。"""
        region = await self.region_repo.get_by_id(region_id)
        if region is None:
            raise NotFoundError("区域不存在，可能已被删除")
        nodes = tree_order(await self.node_repo.get_by_region(region_id))
        messages: defaultdict[str, list[Message]] = defaultdict(list)
        for message in await self.message_repo.get_by_nodes([node.id for node in nodes]):
            if message.status in ("completed", "interrupted") and message.content.strip():
                messages[message.node_id].append(message)
        cards: defaultdict[str, list[KnowledgeCard]] = defaultdict(list)
        for card in await self.knowledge_repo.list_by_region(region_id):
            cards[card.node_id].append(card)
        report = await self.report_repo.latest(region_id)
        merges = await self.merge_repo.by_results([node.id for node in nodes])

        lines = [f"# {region.name}", ""]
        if region.description:
            lines += [region.description, ""]
        lines += ["## 路径图", ""]
        for node in nodes:
            label = "待探索，" if node.virtual else ""
            lines.append(f"{'  ' * node.depth}- {node.title}（{label}{_rounds(messages[node.id])} 轮）")
        by_id = {message.id: message for items in messages.values() for message in items}
        titles = {node.id: node.title for node in nodes}
        for index, node in enumerate(nodes, start=1):
            lines += ["", f"## {index}. {node.title}", ""]
            if node.abstraction_reason:
                lines += [f"*抽象依据：{node.abstraction_reason}*", ""]
            if node.virtual:
                lines += ["*待探索，尚未确认与父主题的关联。*", ""]
            lines += _origin(node, by_id, titles)
            if node.id in merges:
                lines += _merged(merges[node.id])
            for message in messages[node.id]:
                lines += _message(message)
            if cards[node.id]:
                lines += ["**知识卡**", ""]
                lines += [f"- {card.content}" for card in cards[node.id]]
        if report and not report.content.get("checks") and not report.content.get("unavailable"):
            lines += _report(report)
        return region.name, "\n".join(lines).rstrip() + "\n"


def _rounds(messages: list[Message]) -> int:
    return sum(message.role == "assistant" and message.status == "completed" for message in messages)


def _origin(node: Node, by_id: dict[str, Message], titles: dict[str, str]) -> list[str]:
    found = [by_id[link.through] for link in node.sources if link.through in by_id]
    joined = joined_from(node, titles).removeprefix("，")
    if not found:
        return [f"*{joined}*", ""] if joined else []
    places = "、".join(f"「{titles[source.node_id]}」第 {source.seq} 条回答" for source in found)
    origin = f"从{places}分叉" if len(found) == 1 else f"由{places}汇成"
    return [f"*{origin}{f'，{joined}' if joined else ''}*", ""]


def _merged(merge: Merge) -> list[str]:
    lines = ["**融合摘要**", "", *(f"- {section.text}" for section in merge.sections)]
    if merge.disputes:
        lines += ["", "**还没有定论**", "", *(f"- {section.text}" for section in merge.disputes)]
    if merge.question:
        lines += ["", f"想弄清的问题：{merge.question}"]
    return [*lines, ""]


def _message(message: Message) -> list[str]:
    speaker = "你" if message.role == "user" else "AI"
    status = "（未完成）" if message.status == "interrupted" else ""
    return [f"**{speaker} · #{message.seq}**{status}", "", message.content.strip(), ""]


def _report(report: BigBangReport) -> list[str]:
    created: datetime = report.created_at
    note = "，生成后思维脉络已变化" if report.stale else ""
    lines = ["", f"## Big Bang（{created:%Y-%m-%d}{note}）", "", report.content.get("overview", "")]
    if insight := report.content.get("insight"):
        seen = {lines[-1]}
        for field, title in (("discovery", "发现"), ("known", "已知"), ("added", "新联系"),
                             ("limit", "适用边界"), ("verify", "下一次验证")):
            if insight.get(field) and insight[field] not in seen:
                lines.extend(["", f"### {title}", "", insight[field]])
                seen.add(insight[field])
    for key, heading, main, detail in _REPORT_SECTIONS:
        items = report.content.get(key) or []
        if not items:
            continue
        lines += ["", f"### {heading}", ""]
        for item in items:
            text = item.get(main, "")
            extra = item.get(detail) if detail else None
            lines.append(f"- {text}：{extra}" if extra else f"- {text}")
    return lines
