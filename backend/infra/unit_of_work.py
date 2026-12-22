from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from domain.ports import RepositoryIntegrityError


class SQLAlchemyUnitOfWork:
    def __init__(self, session: AsyncSession):
        self.session = session

    async def commit(self) -> None:
        try:
            await self.session.commit()
        except IntegrityError as error:
            raise RepositoryIntegrityError(str(error)) from error

    async def rollback(self) -> None:
        await self.session.rollback()
