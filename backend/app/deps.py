"""唯一的装配点：把 infra 的实现接到 services 需要的端口上。"""

from functools import lru_cache

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import VERSION, settings
from app.deps_diagrams import DiagramService, diagrams_for
from app.deps_practice import creating as illustrations_in_progress, get_practices as get_practices, learning_for
from domain.model_profiles import ModelProfiles, Task
from domain.model_settings import ModelSettings
from domain.ports import EmbeddingClient, EventBus, LLMClient, ModelSettingsStore, UnitOfWork
from infra.db import engine, get_db
from infra.repositories.node_basis import BasisRepository
from infra.repositories.drift import DriftRepository
from services.node_drift import DriftService
from infra.repositories.study import StudyRepository
from infra.repositories.inspiration import InspirationRepository
from services.study_context import StudyContext
from infra.event_bus import InMemoryEventBus
from infra.llm_client import client_for
from infra.model_catalog import read_catalog
from infra.model_probe import LocalEmbeddingClient, probe_capability
from infra.repositories import (
    GenerationRepository, HistoryRepository, KnowledgeRepository, LayoutRepository,
    MergeRepository, MessageRepository, NodeRepository, NodeSummaryRepository,
    OperationRepository, RegionRepository, ReportRepository,
)
from infra.settings_store import FileModelSettingsStore, environment_locks_model
from infra.repositories.capsule import AdoptionRepository
from infra.repositories.figures import FigureRepository
from infra.unit_of_work import SQLAlchemyUnitOfWork
from infra.update_source import source_for
from services.activity_service import ActivityService
from services.abstraction_drafts import AbstractionDrafts
from services.analysis_service import AnalysisService
from services.answer_illustration import AnswerIllustrations
from services.mel_repair import ReasonRepair
from services.rule_repair import RuleRepair
from services.capsule_service import CapsuleService
from services.context_estimate import ContextEstimator
from services.context_manager import ContextWindowConfig
from services.context_native import NativeContext
from services.conversation_service import ConversationService
from services.drafts import Drafts
from services.discovery_service import DiscoveryService
from services.export_service import ExportService
from services.history_service import HistoryService
from services.figure_service import FigureService
from services.graph_views import GraphViews, TreePreview
from infra.repositories.graph_views import GraphViewRepository
from infra.repositories.relations import RelationRepository as GraphRelations
from services.layout_service import LayoutService
from services.merge_drafts import MergeDrafts, MergeRecipient
from services.merge_service import MergeService
from services.node_service import NodeService
from services.node_summaries import MessageSummarizer
from services.operations import LiveOperations, Operations
from services.profile_service import ProfileClient, ProfileService
from services.region_service import RegionService
from services.relation_service import RelationService
from services.semantic_service import RelationDraft, SemanticService
from services.settings_service import SettingsService
from services.update_service import UpdateService


abstraction_drafts = AbstractionDrafts()
merge_drafts = MergeDrafts()
follow_up_results: Drafts[list[str]] = Drafts()
rule_repairs: Drafts[RuleRepair | ReasonRepair] = Drafts()
live_operations = LiveOperations()
tree_drafts: Drafts[TreePreview] = Drafts()
relation_drafts: Drafts[RelationDraft] = Drafts()


def get_settings_store() -> ModelSettingsStore:
    return FileModelSettingsStore(
        settings.model_settings_path,
        defaults=ModelSettings(
            provider=settings.default_provider,
            model=settings.default_llm_model,
            base_url=settings.openai_base_url,
        ),
        locked=environment_locks_model(),
        environment_keys=settings.environment_keys(),
    )


def get_database_path() -> str:
    return engine.url.database or ""


@lru_cache
def get_update_service() -> UpdateService:
    """整个引擎共用一个，否则下载到哪了就没人记得。"""
    return UpdateService(source_for(settings.update_url, settings.update_platform, settings.update_dir), VERSION)


async def get_settings_service(store: ModelSettingsStore = Depends(get_settings_store)) -> SettingsService:
    return SettingsService(store, client_for, read_catalog, real_only=settings.mindnova_real_model_only)


async def get_profile_service(store: ModelSettingsStore = Depends(get_settings_store)) -> ProfileService:
    return ProfileService(store, probe_capability, real_only=settings.mindnova_real_model_only)


async def get_model_profiles(store: ModelSettingsStore = Depends(get_settings_store)) -> ModelProfiles:
    """FastAPI 在同一次请求里只装配一次，摘要、正文和小票看到相同的版本。"""
    return store.load_profiles()


async def get_llm_client(profiles: ModelProfiles = Depends(get_model_profiles)) -> LLMClient:
    return ProfileClient(profiles.chat, client_for(profiles.chat.connection()))


def _task_client(task: Task, profiles: ModelProfiles, chat: LLMClient) -> LLMClient:
    profile = profiles.for_task(task)
    assert profile is not None
    return chat if profile == profiles.chat else ProfileClient(profile, client_for(profile.connection()))


async def get_diagram_client(
    profiles: ModelProfiles = Depends(get_model_profiles), chat: LLMClient = Depends(get_llm_client),
) -> LLMClient:
    return _task_client("diagram", profiles, chat)


async def get_relation_client(
    profiles: ModelProfiles = Depends(get_model_profiles), chat: LLMClient = Depends(get_llm_client),
) -> LLMClient:
    return _task_client("relation", profiles, chat)


async def get_embedding_client(profiles: ModelProfiles = Depends(get_model_profiles)) -> EmbeddingClient | None:
    selected = profiles.for_task("embedding")
    return LocalEmbeddingClient(selected.settings) if selected else None


async def get_event_bus(db: AsyncSession = Depends(get_db)) -> EventBus:
    """每个请求一条总线，消费者和请求共用同一个数据库会话。"""
    activity = ActivityService(RegionRepository(db), NodeRepository(db), SQLAlchemyUnitOfWork(db))
    bus = InMemoryEventBus()
    bus.subscribe("RegionCreated", activity.on_region_created)
    bus.subscribe("MessageAppended", activity.on_message_appended)
    return bus


def _context_manager(db: AsyncSession, summarizer: LLMClient, unit_of_work: UnitOfWork, profiles: ModelProfiles) -> NativeContext:
    return NativeContext(
        MessageRepository(db),
        NodeSummaryRepository(db),
        MessageSummarizer(summarizer),
        unit_of_work,
        NodeRepository(db),
        config=ContextWindowConfig(settings.max_context_messages, profiles.chat.input_budget or settings.max_context_tokens),
        merge_repo=MergeRepository(db), study=StudyContext(StudyRepository(db), profiles),
    )


async def get_history_service(db: AsyncSession = Depends(get_db)) -> HistoryService:
    return HistoryService(
        HistoryRepository(db),
        RegionRepository(db),
        NodeRepository(db),
        MessageRepository(db),
        KnowledgeRepository(db),
        ReportRepository(db),
        LayoutRepository(db),
        SQLAlchemyUnitOfWork(db),
    )


async def get_diagram_service(
    db: AsyncSession = Depends(get_db), history: HistoryService = Depends(get_history_service),
) -> DiagramService:
    return diagrams_for(db, history)


async def get_region_service(
    db: AsyncSession = Depends(get_db),
    history: HistoryService = Depends(get_history_service),
    event_bus: EventBus = Depends(get_event_bus),
) -> RegionService:
    return RegionService(
        RegionRepository(db),
        NodeRepository(db),
        MessageRepository(db),
        NodeSummaryRepository(db),
        event_bus,
        LayoutRepository(db),
        KnowledgeRepository(db),
        ReportRepository(db),
        GenerationRepository(db),
        history,
        HistoryRepository(db),
        SQLAlchemyUnitOfWork(db),
    )


async def get_node_service(
    db: AsyncSession = Depends(get_db),
    history: HistoryService = Depends(get_history_service),
) -> NodeService:
    return NodeService(
        NodeRepository(db),
        MessageRepository(db),
        NodeSummaryRepository(db),
        RegionRepository(db),
        LayoutRepository(db),
        KnowledgeRepository(db),
        ReportRepository(db),
        GenerationRepository(db),
        MergeRepository(db),
        history,
        SQLAlchemyUnitOfWork(db),
        basis=BasisRepository(db),
    )


async def get_capsule_service(
    db: AsyncSession = Depends(get_db),
    nodes: NodeService = Depends(get_node_service),
    history: HistoryService = Depends(get_history_service),
) -> CapsuleService:
    return CapsuleService(
        NodeRepository(db),
        MessageRepository(db),
        RegionRepository(db),
        LayoutRepository(db),
        ReportRepository(db),
        GenerationRepository(db),
        nodes,
        history,
        SQLAlchemyUnitOfWork(db),
        AdoptionRepository(db),
        HistoryRepository(db),
    )


async def get_graph_views(
    db: AsyncSession = Depends(get_db),
    history: HistoryService = Depends(get_history_service),
) -> GraphViews:
    return GraphViews(
        RegionRepository(db), NodeRepository(db), GraphRelations(db), MessageRepository(db),
        GraphViewRepository(db), tree_drafts, history,
    )


async def get_operations(db: AsyncSession = Depends(get_db)) -> Operations:
    """和业务服务共用一个数据库会话，“做成了”才能和结果一起存。"""
    return Operations(OperationRepository(db), SQLAlchemyUnitOfWork(db), live_operations)


async def get_relation_service(db: AsyncSession = Depends(get_db)) -> RelationService:
    """没有模型，也没有提交的能力：它只能看。"""
    return RelationService(RegionRepository(db), NodeRepository(db), MessageRepository(db), GraphRelations(db))


async def get_discovery_service(
    local: RelationService = Depends(get_relation_service), embedding: EmbeddingClient | None = Depends(get_embedding_client),
    profiles: ModelProfiles = Depends(get_model_profiles),
) -> DiscoveryService:
    selected = profiles.for_task("embedding")
    return DiscoveryService(local, embedding, profiles.version, selected.input_budget if selected else None)


async def get_semantic_service(
    db: AsyncSession = Depends(get_db),
    history: HistoryService = Depends(get_history_service),
) -> SemanticService:
    return SemanticService(
        RegionRepository(db), NodeRepository(db), MessageRepository(db), GraphRelations(db),
        relation_drafts, history, SQLAlchemyUnitOfWork(db),
    )


async def get_merge_service(
    db: AsyncSession = Depends(get_db),
    llm_client: LLMClient = Depends(get_llm_client),
    profiles: ModelProfiles = Depends(get_model_profiles),
    history: HistoryService = Depends(get_history_service),
) -> MergeService:
    return MergeService(
        RegionRepository(db),
        NodeRepository(db),
        MessageRepository(db),
        ReportRepository(db),
        GenerationRepository(db),
        MergeRepository(db),
        _task_client("merge", profiles, llm_client),
        history,
        SQLAlchemyUnitOfWork(db),
        MergeRecipient.from_profiles(profiles),
    )


def get_answer_illustrations(request: Request, db: AsyncSession = Depends(get_db)) -> AnswerIllustrations:
    return AnswerIllustrations(
        FigureRepository(db), NodeRepository(db), MessageRepository(db), GenerationRepository(db),
        illustrations_in_progress, learning_for(db), getattr(request.app.state, "graphics", None),
        failure_path=(settings.model_settings_path.parent / "last-mgl-failure.json"
                      if settings.update_platform == "mac" else None),
        repairs=rule_repairs,
    )


def get_figure_service(db: AsyncSession = Depends(get_db)) -> FigureService:
    return FigureService(
        FigureRepository(db), NodeRepository(db), GenerationRepository(db), MessageRepository(db), SQLAlchemyUnitOfWork(db),
        StudyRepository(db),
    )

async def get_conversation_service(
    db: AsyncSession = Depends(get_db),
    history: HistoryService = Depends(get_history_service),
    llm_client: LLMClient = Depends(get_llm_client),
    profiles: ModelProfiles = Depends(get_model_profiles),
    event_bus: EventBus = Depends(get_event_bus), store: ModelSettingsStore = Depends(get_settings_store),
) -> ConversationService:
    unit_of_work = SQLAlchemyUnitOfWork(db)
    return ConversationService(
        figures=get_figure_service(db), inspiration=InspirationRepository(db), profile_valid=lambda: store.load_profiles() == profiles,
        model_version=profiles.version,
        message_repo=MessageRepository(db),
        llm_client=llm_client,
        event_bus=event_bus,
        node_repo=NodeRepository(db),
        generation_repo=GenerationRepository(db),
        history=history,
        unit_of_work=unit_of_work,
        context_manager=_context_manager(db, llm_client, unit_of_work, profiles),
    )

async def get_context_estimator(
    db: AsyncSession = Depends(get_db), profiles: ModelProfiles = Depends(get_model_profiles),
) -> ContextEstimator:
    """只看不写，所以给它的模型是离线替身：就算写错了，也不会花钱。"""
    manager = _context_manager(db, client_for(ModelSettings("fake", "", "")), SQLAlchemyUnitOfWork(db), profiles)
    return ContextEstimator(manager, BasisRepository(db))


async def get_layout_service(
    db: AsyncSession = Depends(get_db), history: HistoryService = Depends(get_history_service),
) -> LayoutService:
    return LayoutService(
        LayoutRepository(db), NodeRepository(db), RegionRepository(db), history, SQLAlchemyUnitOfWork(db)
    )


async def get_analysis_service(
    db: AsyncSession = Depends(get_db),
    llm_client: LLMClient = Depends(get_llm_client),
    profiles: ModelProfiles = Depends(get_model_profiles),
    history: HistoryService = Depends(get_history_service),
) -> AnalysisService:
    unit_of_work = SQLAlchemyUnitOfWork(db)
    return AnalysisService(
        NodeRepository(db),
        MessageRepository(db),
        ReportRepository(db),
        llm_client,
        _context_manager(db, llm_client, unit_of_work, profiles),
        history,
        unit_of_work,
        max_report_tokens=settings.max_report_tokens, study=StudyRepository(db),
        task_clients={task: _task_client(task, profiles, llm_client) for task in ("abstract", "followUps", "report")},
        report_input_budget=profiles.for_task("report").input_budget,
        model_version=profiles.version,
    )


async def get_export_service(db: AsyncSession = Depends(get_db)) -> ExportService:
    return ExportService(
        RegionRepository(db),
        NodeRepository(db),
        MessageRepository(db),
        KnowledgeRepository(db),
        ReportRepository(db),
        MergeRepository(db),
    )


async def get_drift_service(db: AsyncSession = Depends(get_db), nodes: NodeService = Depends(get_node_service)):
    return DriftService(nodes, DriftRepository(db))
