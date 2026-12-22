from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from domain.ports import RepositoryIntegrityError


class SQLiteRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def _flush(self) -> None:
        try:
            await self.db.flush()
        except IntegrityError as error:
            raise RepositoryIntegrityError(str(error)) from error
