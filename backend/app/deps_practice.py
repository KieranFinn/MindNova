"""生题与图解共用消息、请求和模型配置，同一回答在任一方向生成时串行化。"""
from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from infra.db import get_db
from infra.repositories import GenerationRepository, MessageRepository, NodeRepository
from infra.repositories.practice import PracticeRepository
from infra.repositories.study import StudyRepository
from infra.repositories.figures import FigureRepository
from infra.repositories.practice_cases import CaseRepository
from services.learning import Learning
from infra.unit_of_work import SQLAlchemyUnitOfWork
from services.answer_practice import AnswerPractice

creating: set[tuple[str, str]] = set()


def learning_for(db: AsyncSession) -> Learning:
    return Learning(FigureRepository(db), PracticeRepository(db), CaseRepository(db), StudyRepository(db), NodeRepository(db))


def get_practices(db: AsyncSession = Depends(get_db)) -> AnswerPractice:
    return AnswerPractice(PracticeRepository(db), NodeRepository(db), MessageRepository(db),
                          GenerationRepository(db), SQLAlchemyUnitOfWork(db), creating, learning_for(db), StudyRepository(db))
