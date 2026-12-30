"""只供旧数据兼容测试创建分组、归纳和已确认的语义联系。"""
from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import get_embedding_client, get_history_service, get_model_profiles
from domain.model_profiles import ModelProfiles
from domain.ports import EmbeddingClient
from infra.db import get_db
from infra.repositories import MessageRepository, NodeRepository, RegionRepository
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.drafts import Drafts
from services.history_service import HistoryService
from services.discovery_service import DiscoveryService
from services.graph_views import GraphViews, TreePreview
from infra.repositories.graph_views import GraphViewRepository
from infra.repositories.relations import RelationRepository as GraphRelations
from services.relation_service import RelationService
from services.semantic_service import RelationDraft, SemanticService

tree_drafts: Drafts[TreePreview] = Drafts()
relation_drafts: Drafts[RelationDraft] = Drafts()


async def get_graph_views(
    db: AsyncSession = Depends(get_db),
    history: HistoryService = Depends(get_history_service),
) -> GraphViews:
    return GraphViews(
        RegionRepository(db), NodeRepository(db), GraphRelations(db), MessageRepository(db),
        GraphViewRepository(db), tree_drafts, history,
    )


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
