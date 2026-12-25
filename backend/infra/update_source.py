"""从项目的发布页查新版、下载新版。

只问“最新版是哪个”，不带任何对话、设置或编号。
"""

import asyncio
import contextlib
import hashlib
import os
from pathlib import Path
from typing import Callable

import httpx2

from domain.model_settings import origin_of
from domain.ports import UpdateSource
from domain.update import Release, UpdateError

# 外壳按这个名字去取，和 desktop/Sources/Updater.swift、windows/Updater.cs 一致
FILES = {"mac": "update.zip", "windows": "update.exe"}
_TIMEOUT = httpx2.Timeout(30, connect=10)


class WebUpdateSource:
    def __init__(self, manifest_url: str, platform: str, folder: Path):
        self._manifest_url = manifest_url
        self._platform = platform
        self._folder = folder
        self._file = folder / FILES[platform]

    async def latest(self) -> Release:
        try:
            async with self._client() as client:
                response = await client.get(self._manifest_url)
                response.raise_for_status()
            manifest = response.json()
            package = manifest["packages"][self._platform]
            release = Release(
                version=str(manifest["version"]), notes=str(manifest.get("notes", "")),
                url=str(package["url"]), size=int(package["size"]), sha256=str(package["sha256"]).lower(),
            )
        except httpx2.HTTPError as error:
            raise UpdateError("连不上下载新版的地方，请检查网络后再试") from error
        except (ValueError, KeyError, TypeError) as error:
            raise UpdateError("读不懂新版的信息，请稍后再试") from error
        # 清单和安装包必须在同一个地方，免得清单出错时去别处下载东西来运行
        if origin_of(release.url) != origin_of(self._manifest_url):
            raise UpdateError("新版的下载地址不对，没有下载")
        return release

    async def download(self, release: Release, on_progress: Callable[[int], None]) -> None:
        part = self._file.with_name(self._file.name + ".part")
        digest, received = hashlib.sha256(), 0
        try:
            self._folder.mkdir(parents=True, exist_ok=True, mode=0o700)
            async with self._client() as client, client.stream("GET", release.url) as response:
                response.raise_for_status()
                with part.open("wb") as file:
                    async for chunk in response.aiter_raw():
                        received += len(chunk)
                        if received > release.size:
                            break
                        file.write(chunk)
                        digest.update(chunk)
                        on_progress(received)
            if received != release.size or digest.hexdigest() != release.sha256:
                raise UpdateError("下载的内容和发布的对不上，已经丢掉，请重试")
            os.replace(part, self._file)
        except httpx2.HTTPError as error:
            raise UpdateError("下载中途断开了，请重试") from error
        except OSError as error:
            raise UpdateError(f"没能存下新版：{error.strerror}") from error
        finally:
            _remove(part)

    async def is_downloaded(self, release: Release) -> bool:
        return await asyncio.to_thread(self._matches, release)

    async def clear(self) -> None:
        _remove(self._file)

    def _matches(self, release: Release) -> bool:
        try:
            if self._file.stat().st_size != release.size:
                return False
            with self._file.open("rb") as file:
                return hashlib.file_digest(file, "sha256").hexdigest() == release.sha256
        except OSError:
            return False

    @staticmethod
    def _client() -> httpx2.AsyncClient:
        return httpx2.AsyncClient(follow_redirects=True, timeout=_TIMEOUT, headers={"User-Agent": "DeepMind-Query"})


def _remove(path: Path) -> None:
    # 删不掉（比如安装程序还没退出）也不碍事，下次检查时再删
    with contextlib.suppress(OSError):
        path.unlink(missing_ok=True)


def source_for(manifest_url: str, platform: str, folder: Path) -> UpdateSource | None:
    """只有 Mac 和 Windows 的应用会说自己是谁；从源码运行、测试和安卓都不检查更新。"""
    return WebUpdateSource(manifest_url, platform, folder) if platform in FILES else None
