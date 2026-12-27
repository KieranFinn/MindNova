import uuid
from dataclasses import dataclass
from typing import Any

from domain.abstraction import Abstraction, clean_abstraction, root_examples
from domain.analysis import BigBangReport, KnowledgeCard
from domain.capsule import CAPSULES
from domain.datetime_utils import naive_utc, utc_now
from domain.knowledge_search import KnowledgeMatch, rank_knowledge
from domain.message import Message
from domain.figure_blocks import prose
from domain.model_profiles import Task
from domain.node import Node
from domain.ports import (
    History,
    KnowledgeRepository,
    LLMClient,
    MessageRepository,
    NodeRepository,
    ReportRepository,
    RepositoryIntegrityError,
    UnitOfWork,
)
from domain.region_snapshot import build_snapshot
from domain.report_content import InvalidReport, clean_report
from services import prompts
from services.ask_json import BAD_FORMAT, ask_json
from services.context_manager import ContextManager
from services.errors import (
    AnalysisValidationError,
    ConflictError,
    InvalidReferenceError,
    NotFoundError,
    assert_unlocked,
)
from services.operations import Settle, unregistered
from services.tokens import CharTokenEstimator

DEFAULT_REPORT_TOKENS = 24000
# 太少看不出是怎么走过来的，模型只能硬凑。界面里的同名常量要一起改
MIN_REPORT_ROUNDS = 3


@dataclass(frozen=True)
class SourceRef:
    """一条引用指向哪里，界面据此显示“分支 B · 第 4 条”而不是一串 ID。"""

    message_id: str
    node_id: str
    node_title: str
    seq: int
    role: str


@dataclass(frozen=True)
class ReportView:
    report: BigBangReport
    sources: list[SourceRef]
    new_rounds: int


class AnalysisService:
    def __init__(
        self,
        node_repo: NodeRepository,
        message_repo: MessageRepository,
        knowledge_repo: KnowledgeRepository,
        report_repo: ReportRepository,
        llm_client: LLMClient,
        context_manager: ContextManager,
        history: History,
        unit_of_work: UnitOfWork,
        max_report_tokens: int = DEFAULT_REPORT_TOKENS,
        task_clients: dict[Task, LLMClient] | None = None,
        report_input_budget: int | None = None,
        model_version: int = 0,
    ):
        self.node_repo = node_repo
        self.message_repo = message_repo
        self.knowledge_repo = knowledge_repo
        self.report_repo = report_repo
        self.llm_client = llm_client
        self.context_manager = context_manager
        self.history = history
        self.unit_of_work = unit_of_work
        self.max_report_tokens = max_report_tokens
        self.task_clients = task_clients or {}
        self.report_input_budget = report_input_budget
        self.model_version = model_version

    async def abstract_roots(self, roots: list[Node], messages: list[Message] | None = None) -> Abstraction:
        if (
            not roots
            or any(node.parent_id or node.virtual or node.region_id != roots[0].region_id for node in roots)
            or len({node.id for node in roots}) != len(roots)
        ):
            raise InvalidReferenceError("只能概括同一区域的实际起点")

        # 预览传入刚核对过的同一份材料，不能再读一遍，把别的窗口新发的内容带给模型。
        if messages is None:
            messages = await self.message_repo.get_by_nodes([node.id for node in roots])
        examples = root_examples(roots, messages)
        user = prompts.abstraction_user([(node.title, examples[node.id]) for node in roots])
        if user is None:
            raise ConflictError("起点太多，无法在一次请求中完整分析所有起点")
        answer = await self._ask("abstract", prompts.ABSTRACTION_SYSTEM, user)
        try:
            return clean_abstraction(answer, roots)
        except ValueError as error:
            raise AnalysisValidationError(BAD_FORMAT) from error

    async def follow_ups(self, node_id: str, message_id: str) -> list[str]:
        source = await self._completed_assistant(node_id, message_id)
        path = [node.title for node in await self.context_manager.visible_path(node_id)]
        answer = await self._ask(
            "followUps", prompts.FOLLOW_UPS_SYSTEM,
            prompts.follow_ups_user(path, await self._question_of(source), prose(source.content)),
        )
        questions = answer.get("questions")
        if not isinstance(questions, list):
            raise AnalysisValidationError(BAD_FORMAT)
        cleaned = [item.strip() for item in questions if isinstance(item, str) and item.strip()]
        if not cleaned:
            raise AnalysisValidationError(BAD_FORMAT)
        return list(dict.fromkeys(cleaned))[:5]

    async def extract_knowledge(self, node_id: str, message_id: str, settle: Settle = unregistered) -> list[KnowledgeCard]:
        source = await self._completed_assistant(node_id, message_id)
        node = await self.node_repo.get_by_id(node_id)
        assert node is not None
        if node.region_id == CAPSULES:
            raise ConflictError("先把灵感胶囊放进一个区域，再提取知识")
        assert_unlocked(node)
        answer = await self._ask(
            "knowledge", prompts.KNOWLEDGE_SYSTEM,
            prompts.knowledge_user(source.id, await self._question_of(source), prose(source.content)),
        )
        cards = answer.get("cards")
        if not isinstance(cards, list):
            raise AnalysisValidationError(BAD_FORMAT)
        # 这条路径上已经有的内容不再重复建卡；兄弟分支里的不算，它们互相看不见
        known = {card.normalized_content for card in await self.list_knowledge(node_id)}
        fresh: list[KnowledgeCard] = []
        for item in cards:
            if not isinstance(item, dict) or item.get("source_message_id", source.id) != source.id:
                raise AnalysisValidationError(BAD_FORMAT)
            content = item.get("content")
            if not isinstance(content, str) or not content.strip():
                raise AnalysisValidationError(BAD_FORMAT)
            normalized = " ".join(content.lower().split())
            if normalized in known:
                continue
            fresh.append(
                KnowledgeCard(
                    id=str(uuid.uuid4()),
                    region_id=node.region_id,
                    node_id=node.id,
                    source_message_id=source.id,
                    content=content.strip(),
                    normalized_content=normalized,
                    created_at=utc_now(),
                )
            )
            known.add(normalized)
        if not fresh:
            return await self.list_knowledge(node_id)
        # 提取的这几秒里，它可能刚被拿去融合
        held = await self.node_repo.get_by_id(node_id, for_update=True)
        if held is None:
            await self.unit_of_work.rollback()
            raise NotFoundError("节点不存在，可能已被删除")
        try:
            assert_unlocked(held)
        except ConflictError:
            await self.unit_of_work.rollback()
            raise
        await self.history.record(node.region_id, "knowledge", node.id, cards=[card.id for card in fresh])
        try:
            for card in fresh:
                await self.knowledge_repo.save(card)
            await settle(None)
            await self.unit_of_work.commit()
        except RepositoryIntegrityError:
            await self.unit_of_work.rollback()
        return await self.list_knowledge(node_id)

    async def list_knowledge(self, node_id: str) -> list[KnowledgeCard]:
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        visible_ids = {message.id for message in await self.context_manager.visible_messages(node_id)}
        return [
            card
            for card in await self.knowledge_repo.list_by_region(node.region_id)
            if card.source_message_id in visible_ids
        ]

    async def search_knowledge(self, node_id: str, question: str, limit: int = 20) -> list[KnowledgeMatch]:
        return rank_knowledge(await self.list_knowledge(node_id), question, limit)

    async def delete_knowledge(self, node_id: str, card_id: str) -> None:
        """知识会被带进之后的对话，所以记错了的必须能删掉。"""
        # 先取得写锁，再核对可见路径和实际持有者，不能在来源冻结后沿旧快照删除。
        if not await self.node_repo.get_by_id(node_id, for_update=True):
            raise NotFoundError("节点不存在，可能已被删除")
        card = next((card for card in await self.list_knowledge(node_id) if card.id == card_id), None)
        if card is None:
            raise NotFoundError("知识卡不存在，或在当前分支里不可见")
        # 从后代那里也删得到祖先的卡，所以看卡片自己属于谁
        owner = await self.node_repo.get_by_id(card.node_id)
        if not owner or owner.region_id != card.region_id:
            raise NotFoundError("知识卡的来源已经变化")
        assert_unlocked(owner)
        await self.history.record(card.region_id, "forget", card.node_id, cards=[card_id])
        await self.knowledge_repo.delete(card_id)
        await self.unit_of_work.commit()

    async def _report_nodes(self, region_id: str) -> list[Node]:
        # 待探索的建议还不属于用户走过的路径。
        return [node for node in await self.node_repo.get_by_region(region_id) if not node.virtual]

    async def _check_report_sources(self, nodes: list[Node], messages: list[Message]) -> bool:
        """原始材料必须仍然存在。仅扩充或调整路径时保留已生成的报告，并标出变化。"""
        # 模型返回才取写锁，复核到保存之间不会再有分支被移走。区域可能已被整片删除。
        await self.node_repo.get_by_id(nodes[0].id, for_update=True)
        current = {n.id: n for n in await self._report_nodes(nodes[0].region_id)}
        removed = any(
            (now := current.get(n.id)) is None
            or (now.created_at, now.adoption_version) != (n.created_at, n.adoption_version)
            for n in nodes
        )
        if not removed:
            originals = {m.id: m for m in await self.message_repo.get_by_nodes([n.id for n in nodes])}
            removed = any(originals.get(m.id) != m for m in messages)
        if removed:
            await self.unit_of_work.rollback()
            raise ConflictError(
                "生成期间有来源已移走或改写。本次已调用模型，未保存报告，也不会自动重试。",
                "report_sources_changed",
            )

        def path(n: Node):
            return n.parent_id, n.depth, n.title, n.sources

        # 摆放位置、最近访问时间和冻结状态不改变报告里的探索路径。
        return len(current) != len(nodes) or any(path(current[n.id]) != path(n) for n in nodes)

    async def generate_bigbang(self, region_id: str, settle: Settle = unregistered) -> BigBangReport:
        nodes = await self._report_nodes(region_id)
        if not nodes:
            raise NotFoundError("区域不存在，可能已被删除")
        messages = [
            message
            for message in await self.message_repo.get_by_nodes([node.id for node in nodes])
            if message.status == "completed" and message.content.strip()
        ]
        rounds = sum(message.role == "assistant" for message in messages)
        if rounds < MIN_REPORT_ROUNDS:
            raise ConflictError(f"聊满 {MIN_REPORT_ROUNDS} 轮才能生成报告，现在有 {rounds} 轮")
        cost = CharTokenEstimator().estimate
        limit = self.max_report_tokens
        if self.report_input_budget:
            # 两条消息的头部、原文编号和覆盖说明也算在输入上限内。
            available = self.report_input_budget - cost(prompts.BIGBANG_SYSTEM) - 6
            limit = max(1, available - 64 - len(messages) * 2)
        snapshot = build_snapshot(nodes, messages, cost, limit)
        if self.report_input_budget and (cost(snapshot.text) > available or not snapshot.stats["coverage"]["included"]):
            raise ConflictError("报告材料放不进这套模型的输入预算，请增大预算或为报告更换模型")
        answer = await self._ask("report", prompts.BIGBANG_SYSTEM, snapshot.text)
        try:
            content = clean_report(answer, snapshot.aliases)
        except InvalidReport as error:
            raise AnalysisValidationError(f"{error}，请重新生成；上次的报告还在") from error
        content["stats"] = snapshot.stats
        stale = await self._check_report_sources(nodes, messages)
        report = BigBangReport(str(uuid.uuid4()), region_id, content, stale, utc_now())
        await self.history.record(region_id, "report", report=report.id)
        await self.report_repo.save(report)
        await settle(report.id)
        await self.unit_of_work.commit()
        return report

    async def latest_bigbang(self, region_id: str) -> BigBangReport | None:
        if not await self._report_nodes(region_id):
            raise NotFoundError("区域不存在，可能已被删除")
        return await self.report_repo.latest(region_id)

    async def report(self, region_id: str, report_id: str | None) -> BigBangReport:
        found = next((item for item in await self.report_repo.list_by_region(region_id) if item.id == report_id), None)
        if found is None:
            raise NotFoundError("这份报告不在了")
        return found

    async def describe_report(self, report: BigBangReport) -> ReportView:
        nodes = {node.id: node for node in await self._report_nodes(report.region_id)}
        messages = {message.id: message for message in await self.message_repo.get_by_nodes(list(nodes))}
        sources = [
            SourceRef(message.id, message.node_id, nodes[message.node_id].title, message.seq, message.role)
            for source_id in report.content.get("source_ids", [])
            if (message := messages.get(source_id))
        ]
        generated_at = naive_utc(report.created_at)
        answers = [m for m in messages.values() if m.role == "assistant" and m.status == "completed" and m.content.strip()]
        new_rounds = sum(naive_utc(m.created_at) > generated_at for m in answers)
        # 生成中仍可继续聊天。新回答若早于报告写入时间，也要相对原始快照计入。
        stats = report.content.get("stats")
        if isinstance(stats, dict) and type(rounds := stats.get("rounds")) is int and rounds >= 0:
            new_rounds = max(new_rounds, len(answers) - rounds)
        return ReportView(report, sources, new_rounds)

    async def region_of(self, node_id: str) -> str:
        node = await self.node_repo.get_by_id(node_id)
        if node is None:
            raise NotFoundError("节点不存在，可能已被删除")
        return node.region_id

    async def _completed_assistant(self, node_id: str, message_id: str) -> Message:
        if await self.node_repo.get_by_id(node_id) is None:
            raise NotFoundError("节点不存在，可能已被删除")
        message = await self.message_repo.get_by_id(message_id)
        if message is None:
            raise NotFoundError("消息不存在，可能已被删除")
        if message.node_id != node_id or message.role != "assistant":
            raise InvalidReferenceError("只能分析当前节点里的回答")
        if message.status != "completed":
            raise ConflictError("这条回答还没有生成完，不能分析")
        return message

    async def _question_of(self, answer: Message) -> str | None:
        earlier = [m for m in await self.message_repo.get_by_node(answer.node_id) if m.seq < answer.seq]
        return earlier[-1].content if earlier and earlier[-1].role == "user" else None

    async def _ask(self, task: Task, system: str, user: str) -> dict[str, Any]:
        return await ask_json(self.task_clients.get(task, self.llm_client), system, user)
