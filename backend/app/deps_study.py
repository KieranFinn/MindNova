"""个人学习相关服务的装配。"""
from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import get_history_service, get_model_profiles
from app.sync_owner import SyncOwner
from domain.model_profiles import ModelProfiles
from infra.db import get_db
from infra.repositories import KnowledgeRepository, MessageRepository, NodeRepository
from infra.repositories.cards import CardRepository
from infra.repositories.figures import FigureRepository
from infra.repositories.practice import PracticeRepository
from infra.repositories.practice_cases import CaseRepository
from infra.repositories.study import StudyRepository
from infra.repositories.research import ResearchRepository
from infra.repositories.research_region import ResearchRegionRepository
from services.research_region import ResearchRegions
from services.research_service import ResearchService
from infra.repositories.inspiration import InspirationRepository
from services.insight_service import InsightService
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.study_context import StudyContext
from services.card_editor import CardEditor
from services.history_service import HistoryService
from services.study_service import StudyService


def get_research_regions(db: AsyncSession = Depends(get_db)) -> ResearchRegions:
    return ResearchRegions(ResearchRegionRepository(db))


def get_research(db: AsyncSession = Depends(get_db)) -> ResearchService:
    return ResearchService(ResearchRepository(db))


def get_sync_owner(db: AsyncSession = Depends(get_db), service: ResearchService = Depends(get_research)) -> SyncOwner:
    return SyncOwner(db, service)


def get_insights(db: AsyncSession = Depends(get_db)) -> InsightService:
    return InsightService(InspirationRepository(db), NodeRepository(db), SQLAlchemyUnitOfWork(db))


def get_study(db: AsyncSession = Depends(get_db), profiles: ModelProfiles = Depends(get_model_profiles)) -> StudyService:
    return StudyService(StudyContext(StudyRepository(db), profiles), NodeRepository(db), FigureRepository(db),
                        PracticeRepository(db), CaseRepository(db), SQLAlchemyUnitOfWork(db))


def get_card_editor(db: AsyncSession = Depends(get_db), history: HistoryService = Depends(get_history_service)) -> CardEditor:
    return CardEditor(NodeRepository(db), MessageRepository(db), KnowledgeRepository(db),
                      CardRepository(db), StudyRepository(db), history, SQLAlchemyUnitOfWork(db))
