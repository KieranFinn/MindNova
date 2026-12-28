"""Mac 本机研究工具端口。不转发 HTTP，不接受路径，不向工具提供管理接口。"""
import asyncio
from collections import deque
from contextlib import asynccontextmanager, suppress
import os
from pathlib import Path
import stat
import time

from app.research_audit import note
from app.sync_owner import connection_changed
from domain.mtl import Invalid, MAX_REQUEST, canonical, decode
from infra.db import AsyncSessionLocal
from infra.repositories.research import ResearchRepository
from services.research_gateway import ResearchGateway
from services.research_service import ResearchService


class Listener:
    """限制活跃会话和每分钟请求数，断线不自动重放任何写入。"""
    def __init__(self):
        self.jobs = set()
        self.recent = deque()

    def _admit(self):
        now = time.monotonic()
        while self.recent and now - self.recent[0] >= 60:
            self.recent.popleft()
        if len(self.jobs) > 8 or len(self.recent) >= 60:
            raise Invalid("连接", "本机请求过多，请稍后重试", "busy")
        self.recent.append(now)

    async def _request(self, reader):
        self._admit()
        try:
            raw = await reader.readuntil(b"\n")
        except (asyncio.LimitOverrunError, asyncio.IncompleteReadError):
            raise Invalid("请求", "需要不超过 768 KiB 的单行 JSON")
        packet = decode(raw)
        async with AsyncSessionLocal() as session:
            service = ResearchService(ResearchRepository(session))
            gateway = ResearchGateway(service)
            try:
                value = await gateway.call(packet)
            except Invalid as exc:
                await asyncio.to_thread(note, gateway.audit, exc.code)
                raise
            except (TypeError, ValueError):
                await asyncio.to_thread(note, gateway.audit, "invalid")
                raise
            if gateway.audit and gateway.audit[1] == "connection.revoke":
                if not await connection_changed(gateway.audit[0], "revoke"):
                    value["syncWarning"] = True
            await asyncio.to_thread(note, gateway.audit, "ok")
            return value

    async def handle(self, reader, writer):
        job = asyncio.current_task()
        self.jobs.add(job)
        try:
            try:
                value = await asyncio.wait_for(self._request(reader), timeout=10)
                response = {"ok": True, "result": value}
            except Invalid as error:
                response = {"ok": False, "code": error.code, "message": str(error)}
            except TimeoutError:
                response = {"ok": False, "code": "timeout", "message": "响应超时，请先查询原请求的回执。"}
            except (ValueError, TypeError):
                response = {"ok": False, "code": "invalid", "message": "请核对请求的字段和内容。"}
            except Exception:
                # 不把含参数的数据库错误、路径、配对码或原文写到日志或响应。
                response = {"ok": False, "code": "unavailable", "message": "暂不可用，写入请先查询回执。"}
            with suppress(OSError, TimeoutError):
                writer.write(canonical(response).encode() + b"\n")
                await asyncio.wait_for(writer.drain(), timeout=3)
        finally:
            self.jobs.discard(job)
            writer.close()

    async def stop(self):
        jobs = list(self.jobs)
        for task in jobs:
            task.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)


def _bind(directory: Path):
    import fcntl

    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError()
    lock = os.open(directory / "connect.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        address = directory / "connect.sock"
        with suppress(FileNotFoundError):
            info = address.lstat()
            if info.st_uid != os.getuid() or not stat.S_ISSOCK(info.st_mode):
                raise PermissionError()
            address.unlink()
        return lock, address
    except BaseException:
        os.close(lock)
        raise


@asynccontextmanager
async def research_socket(app):
    app.state.research_online = False
    if not getattr(app.state, "research_owner", False):
        yield
        return
    listener = Listener()
    lock, server = None, None
    try:
        try:
            lock, address = _bind(Path.home() / ".deepmind-query" / "research")
            server = await asyncio.start_unix_server(listener.handle, str(address), limit=MAX_REQUEST,
                                                     backlog=8, start_serving=False)
            address.chmod(0o600)
            await server.start_serving()
            app.state.research_online = True
        except OSError:
            # 目录权限不合适、路径过长或已有实例时，保留应用与文件接入。
            pass
        yield
    finally:
        app.state.research_online = False
        if server:
            server.close()
            await server.wait_closed()
            await listener.stop()
            with suppress(OSError):
                address.unlink()
        if lock is not None:
            os.close(lock)
