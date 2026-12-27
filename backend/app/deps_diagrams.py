"""图示装配单独放置，和演化步骤、请求登记共用当前事务。"""

from sqlalchemy.ext.asyncio import AsyncSession

from infra.repositories import GenerationRepository, MessageRepository, NodeRepository, RegionRepository
from infra.repositories.diagrams import DiagramRepository
from infra.repositories.relations import RelationRepository
from services.diagram_service import DiagramDraft, DiagramService
from services.drafts import Drafts
from services.history_service import HistoryService

diagram_drafts: Drafts[DiagramDraft] = Drafts()


def diagrams_for(db: AsyncSession, history: HistoryService) -> DiagramService:
    return DiagramService(
        RegionRepository(db), NodeRepository(db), MessageRepository(db),
        GenerationRepository(db), RelationRepository(db), DiagramRepository(db),
        history, diagram_drafts,
    )
