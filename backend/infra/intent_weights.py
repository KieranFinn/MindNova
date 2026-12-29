"""权重存放在应用包外。只通过有长度上限的固定 HTTPS 来源写入临时文件。"""
import asyncio
import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
from pathlib import Path
from typing import BinaryIO, Callable
from urllib.parse import urljoin, urlsplit

from httpx2 import AsyncClient, HTTPError, Timeout, TimeoutException

from domain.local_intent import WEIGHTS, Choice, LocalFailure, Variant, Weight, WeightState

_INTEGRITY = "模型校验未通过。请重新下载，原来的模型不会被替换。"
_NETWORK = "下载未完成，请检查与 Hugging Face 的连接后继续。"


def _trusted(url: str) -> bool:
    u = urlsplit(url)
    return bool(u.scheme == "https" and u.username is None and u.hostname and u.port in (None, 443)
                and (u.hostname == "huggingface.co" or u.hostname.endswith((".hf.co", ".huggingface.co"))))


def _open(path: Path, write: bool = False) -> BinaryIO:
    flags = os.O_CREAT | os.O_WRONLY if write else os.O_RDONLY
    fd = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    value = os.fstat(fd)
    if not stat.S_ISREG(value.st_mode) or value.st_nlink != 1 or value.st_uid != os.getuid():
        os.close(fd)
        raise LocalFailure("请检查本机模型文件权限。")
    return os.fdopen(fd, "wb" if write else "rb")


def _stamp(info: os.stat_result) -> tuple:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _size(path: Path) -> int:
    try:
        info = path.lstat()
        if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid():
            return info.st_size
    except OSError:
        pass
    return 0


def _verify(stream: BinaryIO, weight: Weight) -> tuple:
    before = _stamp(os.fstat(stream.fileno()))
    if before[2] != weight.size or hashlib.file_digest(stream, "sha256").hexdigest() != weight.digest:
        raise LocalFailure(_INTEGRITY)
    if _stamp(os.fstat(stream.fileno())) != before:
        raise LocalFailure(_INTEGRITY)
    stream.seek(0)
    return before


async def _download(weight: Weight, stream: BinaryIO, offset: int) -> None:
    url = weight.url
    headers = {"Accept-Encoding": "identity"}
    if offset:
        headers["Range"] = f"bytes={offset}-"
    try:
        async with asyncio.timeout(3600), AsyncClient(timeout=Timeout(45, connect=15), trust_env=False,
                                                      follow_redirects=False) as client:
            for _ in range(5):
                if not _trusted(url):
                    raise LocalFailure("模型下载地址不在许可范围内。")
                async with client.stream("GET", url, headers=headers) as response:
                    if response.status_code in (301, 302, 303, 307, 308) and response.headers.get("location"):
                        url = urljoin(url, response.headers["location"])
                        continue
                    if response.status_code == 200:
                        offset = 0
                    elif response.status_code == 206:
                        if response.headers.get("Content-Range") != f"bytes {offset}-{weight.size-1}/{weight.size}":
                            raise LocalFailure(_NETWORK)
                    else:
                        raise LocalFailure(_NETWORK)
                    size = response.headers.get("Content-Length")
                    if size is not None and int(size) != weight.size - offset:
                        raise LocalFailure(_NETWORK)
                    if response.headers.get("Content-Encoding", "identity") != "identity":
                        raise LocalFailure(_NETWORK)
                    stream.seek(offset)
                    stream.truncate()
                    async for chunk in response.aiter_raw(chunk_size=256 * 1024):
                        if offset + len(chunk) > weight.size:
                            raise LocalFailure(_INTEGRITY)
                        stream.write(chunk)
                        offset += len(chunk)
                    if offset == weight.size:
                        stream.flush()
                        os.fsync(stream.fileno())
                        return
                    raise LocalFailure(_NETWORK)
    except (TimeoutError, TimeoutException):
        raise LocalFailure("下载超时。已保留下载进度，可以继续。") from None
    except (HTTPError, ValueError, UnicodeError):
        raise LocalFailure(_NETWORK) from None
    raise LocalFailure(_NETWORK)


class IntentWeights:
    def __init__(self, root: Path, settings: Path | None = None):
        self.root = root
        self.settings = settings or root / "intent.json"
        self.verified: dict[str, tuple] = {}
        self.bad: dict[str, tuple] = {}

    def _prepare(self) -> None:
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.root.is_symlink() or self.root.stat().st_uid != os.getuid():
            raise LocalFailure("请检查本机模型目录权限。")
        self.root.chmod(0o700)

    def read(self) -> Choice:
        try:
            with _open(self.settings) as file:
                raw = json.loads(file.read(1024))
            if (raw["selected"] is None or raw["selected"] in WEIGHTS) and re.fullmatch(r"[0-9a-f]{32}", raw["revision"]):
                return Choice(raw["selected"], raw["revision"])
        except FileNotFoundError:
            return Choice()
        except (OSError, KeyError, TypeError, ValueError, LocalFailure):
            pass
        raise LocalFailure("本地意图偏好无法读取，已暂停预测。请重新选择意图模型。")

    def write(self, choice: Choice) -> None:
        self._prepare()
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=self.settings.parent, mode="w", delete=False) as file:
                temp = Path(file.name)
                json.dump({"selected": choice.selected, "revision": choice.revision}, file)
                file.flush()
                os.fsync(file.fileno())
            temp.replace(self.settings)
        finally:
            if temp:
                temp.unlink(missing_ok=True)

    def state(self, variant: Variant) -> WeightState:
        weight = WEIGHTS[variant]
        path = self.root / weight.name
        installed = _size(path) == weight.size
        if installed and variant in self.bad:
            try:
                installed = self.bad[variant] != _stamp(path.lstat())
            except OSError:
                installed = False
        return WeightState(variant, weight.size, installed, _size(self.root / (weight.name + ".part")))

    def lease(self) -> BinaryIO:
        """由子进程继承排他锁，直到它真正退出。多个窗口、多个版本也不能叠加载入。"""
        import fcntl

        self._prepare()
        file = _open(self.root / ".active.lock", True)
        try:
            fcntl.flock(file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            file.close()
            raise LocalFailure("另一个 MindNova 正在使用本机意图模型。") from None
        return file

    def remove(self, variant: Variant) -> None:
        self._prepare()
        file = self.root / WEIGHTS[variant].name
        file.with_suffix(".gguf.part").unlink(missing_ok=True)
        file.unlink(missing_ok=True)
        self.verified.pop(variant, None)
        self.bad.pop(variant, None)

    def checked(self, variant: Variant) -> BinaryIO:
        weight = WEIGHTS[variant]
        stream = _open(self.root / weight.name)
        try:
            stamp = _stamp(os.fstat(stream.fileno()))
            if self.verified.get(variant) != stamp:
                self.verified[variant] = _verify(stream, weight)
            self.bad.pop(variant, None)
            return stream
        except LocalFailure:
            self.bad[variant] = stamp
            stream.close()
            raise
        except BaseException:
            stream.close()
            raise

    async def install(self, variant: Variant, checking: Callable[[], None]) -> None:
        self._prepare()
        weight = WEIGHTS[variant]
        path = self.root / weight.name
        partial = path.with_suffix(".gguf.part")
        offset = _size(partial)
        if offset > weight.size:
            partial.unlink()
            offset = 0
        if offset < weight.size:
            if shutil.disk_usage(self.root).free < weight.size - offset + 100_000_000:
                raise LocalFailure("磁盘空间不足，请释放空间后继续下载。")
            with _open(partial, True) as stream:
                await _download(weight, stream, offset)
        checking()

        def check() -> tuple:
            with _open(partial) as stream:
                return _verify(stream, weight)

        try:
            verified = await asyncio.to_thread(check)
            if _stamp(partial.lstat()) != verified:
                raise LocalFailure(_INTEGRITY)
        except LocalFailure:
            partial.unlink(missing_ok=True)
            raise
        partial.replace(path)
        self.verified.pop(variant, None)
        self.bad.pop(variant, None)
