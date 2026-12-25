import asyncio
from dataclasses import replace

from domain.ports import UpdateSource
from domain.update import Release, UpdateError, UpdateStatus, is_newer


class UpdateService:
    """检查和下载新版。装上去要换掉应用自己，由外壳来做。

    整个引擎只有一个：下载到哪了要在几次请求之间记着。
    """

    def __init__(self, source: UpdateSource | None, current: str):
        self._source = source
        self._status = UpdateStatus(supported=source is not None and bool(current), current=current)
        self._release: Release | None = None
        self._downloading: asyncio.Task | None = None

    def status(self) -> UpdateStatus:
        return self._status

    async def check(self) -> UpdateStatus:
        source = self._supported_source()
        if self._status.stage == "downloading":
            return self._status
        release = await source.latest()
        if self._status.stage == "downloading":  # 等回信的时候已经点了下载
            return self._status
        if not is_newer(release.version, self._status.current):
            await source.clear()  # 上次更新用过的安装包，不留着占地方
            self._release = None
            self._status = UpdateStatus(supported=True, current=self._status.current)
            return self._status
        ready = await source.is_downloaded(release)
        self._release = release
        self._status = UpdateStatus(
            supported=True, current=self._status.current, stage="ready" if ready else "available",
            latest=release.version, notes=release.notes, progress=100 if ready else 0,
        )
        return self._status

    async def start_download(self) -> UpdateStatus:
        source = self._supported_source()
        if self._release is None:
            await self.check()  # 引擎中途重新启动过，界面还记得有新版，这里却忘了
        if self._release and self._status.stage == "available":
            self._status = replace(self._status, stage="downloading", progress=0, message=None)
            self._downloading = asyncio.create_task(self._download(source, self._release))
        return self._status

    async def close(self) -> None:
        """应用退出时别让下载拖着。"""
        if self._downloading and not self._downloading.done():
            self._downloading.cancel()
            await asyncio.gather(self._downloading, return_exceptions=True)

    async def _download(self, source: UpdateSource, release: Release) -> None:
        def progressed(received: int) -> None:
            self._status = replace(self._status, progress=min(99, received * 100 // max(release.size, 1)))

        try:
            await source.download(release, progressed)
            self._status = replace(self._status, stage="ready", progress=100)
        except UpdateError as error:
            self._status = replace(self._status, stage="available", progress=0, message=str(error))
        except BaseException:
            # 不管怎么停的，都要能再点一次，不能一直停在“正在下载”
            self._status = replace(self._status, stage="available", progress=0, message="下载没有完成，请重试")
            raise

    def _supported_source(self) -> UpdateSource:
        if self._source is None or not self._status.supported:
            raise UpdateError("这个版本不能自动更新")
        return self._source
