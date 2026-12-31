"""个人学习相关服务的装配。"""
from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import get_llm_client, get_operations, get_model_profiles, get_settings_store
from app.node_inspiration import Suggestions
from app.node_reviews import NodeReviews
from app.light_tasks import once
from app.sync_owner import SyncOwner
from domain.model_profiles import ModelProfiles
from infra.db import get_db
from infra.repositories import GenerationRepository, MessageRepository, NodeRepository, RegionRepository
from infra.repositories.mkl_material import MaterialReader
from infra.repositories.practice import PracticeRepository
from infra.repositories.study import StudyRepository
from infra.repositories.research import ResearchRepository
from infra.repositories.research_region import ResearchRegionRepository
from services.research_region import ResearchRegions
from services.research_service import ResearchService
from infra.repositories.inspiration import InspirationRepository
from services.insight_service import InsightService
from services.intent_service import IntentService
from services.embedded_intent import EmbeddedIntent
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.study_context import StudyContext
from infra.repositories.node_basis import BasisRepository
from services.knowledge_units import KnowledgeUnits
from services.study_service import StudyService


def get_embedded_intent(request: Request) -> EmbeddedIntent | None:
    return getattr(request.app.state, "embedded_intent", None)


def get_intent_service(request: Request, node_id: str, db: AsyncSession = Depends(get_db),
                       profiles=Depends(get_model_profiles)) -> IntentService:
    reviews = getattr(request.app.state, "node_reviews", None)
    return IntentService(NodeRepository(db), MessageRepository(db), GenerationRepository(db), RegionRepository(db),
                         BasisRepository(db), StudyContext(StudyRepository(db), profiles),
                         reviews.joins.get((db.bind, node_id)) if reviews else None)


def get_research_regions(db: AsyncSession = Depends(get_db)) -> ResearchRegions:
    return ResearchRegions(ResearchRegionRepository(db))


def get_research(db: AsyncSession = Depends(get_db)) -> ResearchService:
    return ResearchService(ResearchRepository(db))


def get_sync_owner(db: AsyncSession = Depends(get_db), service: ResearchService = Depends(get_research)) -> SyncOwner:
    return SyncOwner(db, service)


def get_insights(db: AsyncSession = Depends(get_db)) -> InsightService:
    return InsightService(InspirationRepository(db), NodeRepository(db), SQLAlchemyUnitOfWork(db))


def get_suggestions(request: Request, db: AsyncSession = Depends(get_db), service=Depends(get_insights),
                    profiles=Depends(get_model_profiles), local=Depends(get_embedded_intent)) -> Suggestions:
    reviews = getattr(request.app.state, "node_reviews", None)
    sparks = reviews.sparks if reviews and not reviews.closed else None
    return Suggestions(db, service, sparks, profiles, local)


def get_study(db: AsyncSession = Depends(get_db), profiles: ModelProfiles = Depends(get_model_profiles)) -> StudyService:
    return StudyService(StudyContext(StudyRepository(db), profiles), NodeRepository(db), SQLAlchemyUnitOfWork(db))


def get_knowledge_units(db: AsyncSession = Depends(get_db)) -> KnowledgeUnits:
    return KnowledgeUnits(NodeRepository(db), MessageRepository(db), StudyRepository(db), MaterialReader(db))


def get_node_reviews(request: Request, db: AsyncSession = Depends(get_db), settings=Depends(get_settings_store),
                     profiles=Depends(get_model_profiles), client=Depends(get_llm_client),
                     local=Depends(get_embedded_intent)):
    reviews = getattr(request.app.state, "node_reviews", None)
    if not reviews or reviews.closed:
        request.app.state.node_reviews = reviews = NodeReviews()

    def register(service, version, plan):
        listener = reviews.dispatch(db, settings, profiles, client, local, version, plan, service=service)
        service.event_bus.subscribe("MessageAppended", listener)
    return register


def get_practice_analysis(settings=Depends(get_settings_store), profiles=Depends(get_model_profiles),
                          client=Depends(get_llm_client), operations=Depends(get_operations)):
    def analyze(scope, region, version, work):
        return once("coach", scope, region, version, profiles, settings, client, operations, work)
    return analyze
