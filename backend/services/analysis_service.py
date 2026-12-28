from collections.abc import Callable
from typing import Any

from domain.abstraction import Abstraction, clean_abstraction, root_examples
from domain.analysis import BigBangReport, KnowledgeCard
from domain.capsule import CAPSULES
from domain.knowledge_search import KnowledgeMatch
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
    UnitOfWork,
)
from domain.study import StudyStore
from services import prompts
from services.visibility import require_node
from services.answer_context import completed_assistant
from services.knowledge_cards import KnowledgeCards
from services.ask_json import BAD_FORMAT, ask_json
from services.context_manager import ContextManager
from services.errors import (
    AnalysisValidationError,
    ConflictError,
    InvalidReferenceError,
    NotFoundError,
)
from services.operations import Settle, unregistered
from services.bigbang import BigBang, ReportView, SourceRef

DEFAULT_REPORT_TOKENS = 24000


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
        study: StudyStore | None = None,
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
        self.study = study
        self.cards = KnowledgeCards(node_repo, message_repo, knowledge_repo,
                                    self.task_clients.get("knowledge", llm_client), context_manager, history, unit_of_work)
        self.bigbang = BigBang(
            node_repo, message_repo, report_repo, study, history, unit_of_work,
            self.task_clients.get("report", llm_client), report_input_budget or max_report_tokens,
        )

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
        target = await require_node(self.node_repo, node_id)
        source = await completed_assistant(self.message_repo, node_id, message_id)
        path = [node.title for node in await self.context_manager.visible_path(target)]
        answer = await self._ask(
            "followUps", prompts.FOLLOW_UPS_SYSTEM,
            prompts.follow_ups_user(path, await self.message_repo.question_of(source), prose(source.content)),
        )
        questions = answer.get("questions")
        if not isinstance(questions, list):
            raise AnalysisValidationError(BAD_FORMAT)
        cleaned = [item.strip() for item in questions if isinstance(item, str) and item.strip()]
        if not cleaned:
            raise AnalysisValidationError(BAD_FORMAT)
        return list(dict.fromkeys(cleaned))[:5]

    async def extract_knowledge(self, node_id: str, message_id: str, settle: Settle = unregistered) -> list[KnowledgeCard]:
        return await self.cards.extract_knowledge(node_id, message_id, settle)

    async def list_knowledge(self, node_id: str) -> list[KnowledgeCard]:
        return await self.cards.list_knowledge(node_id)

    async def search_knowledge(self, node_id: str, question: str, limit: int = 20) -> list[KnowledgeMatch]:
        return await self.cards.search_knowledge(node_id, question, limit)

    async def delete_knowledge(self, node_id: str, card_id: str, version: int | None = None) -> None:
        await self.cards.delete_knowledge(node_id, card_id, version)

    async def _report_nodes(self, region_id: str) -> list[Node]:
        # 待探索的建议还不属于用户走过的路径。
        return [node for node in await self.node_repo.get_by_region(region_id) if not node.virtual]

    async def generate_bigbang(
        self, region_id: str, settle: Settle = unregistered, *, token: str | None = None,
        include_study: bool = False, model_current: Callable[[], bool] = lambda: True,
    ) -> BigBangReport:
        return await self.bigbang.generate(region_id, settle, token=token, include_study=include_study,
                                           model_current=model_current)

    async def latest_bigbang(self, region_id: str) -> BigBangReport | None:
        if region_id == CAPSULES or not await self._report_nodes(region_id):
            raise NotFoundError("区域不存在，可能已被删除")
        return await self.report_repo.latest(region_id)

    async def report(self, region_id: str, report_id: str | None) -> BigBangReport:
        found = await self.report_repo.report_by_id(region_id, report_id) if report_id and region_id != CAPSULES else None
        if found is None:
            raise NotFoundError("这次 Big Bang 已经不在本区。")
        return found

    async def describe_report(self, report: BigBangReport) -> ReportView:
        # 只读这一份的有效出处与聚合数量。不为看一条历史把区域里的正文全部装入内存。
        rows, new_rounds = await self.report_repo.report_details(report)
        return ReportView(report, [SourceRef(*row) for row in rows], new_rounds)

    async def region_of(self, node_id: str) -> str:
        return (await require_node(self.node_repo, node_id)).region_id

    async def _ask(self, task: Task, system: str, user: str) -> dict[str, Any]:
        return await ask_json(self.task_clients.get(task, self.llm_client), system, user)
