"""可选只读图形数据。目录锁定在签名应用内，安装包独立交付，不运行第三方代码。"""
import asyncio
import hashlib
import json
import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from httpx2 import AsyncClient, HTTPError, Timeout


class GraphicsLibrary:
    def __init__(self, destination: Path, depot: Path, origin: str = ""):
        catalog = Path(__file__).with_name("graphics_catalog.json")
        self.catalog = {item["id"]: item for item in json.loads(catalog.read_bytes())}
        self.root = destination
        self.depot = depot
        self.origin = origin.rstrip("/")
        if self.origin:
            url = urlsplit(self.origin)
            if (url.scheme != "https" or not url.hostname or url.username is not None or url.password is not None
                    or url.query or url.fragment):
                raise ValueError("资源包源必须是独立的 HTTPS 目录")
        self.lock = asyncio.Lock()

    def _read(self, folder: Path, key: str) -> bytes:
        size = self.catalog[key]["bytes"]
        path = folder / (key + ".mglpack")
        if not path.is_file() or path.is_symlink():
            raise FileNotFoundError
        with path.open("rb") as file:
            return file.read(size + 1)

    def _verify(self, key: str, data: bytes) -> dict:
        entry = self.catalog[key]
        if len(data) != entry["bytes"] or hashlib.sha256(data).hexdigest() != entry["sha256"]:
            raise ValueError("图形包校验失败，请重新获取完整的资源包。")
        parsed = json.loads(data)
        if parsed["format"] != 1 or parsed["id"] != key or len(parsed["parts"]) != entry["count"]:
            raise ValueError("图形包版本不兼容。")
        return parsed["parts"]

    def _installed(self, key: str) -> dict:
        try:
            return self._verify(key, self._read(self.root, key))
        except (OSError, ValueError):
            return {}

    def snapshot(self) -> dict:
        # 一次生成锁定一次内容。中途移除包不影响这一轮，磁盘损坏时只使用其余有效包。
        return {name: part for key in self.catalog for name, part in self._installed(key).items()}

    def listing(self) -> dict:
        items = []
        for key, meta in self.catalog.items():
            status = "installed" if self._installed(key) else (
                "invalid" if (self.root / (key + ".mglpack")).exists() else "available")
            items.append({k:v for k,v in meta.items() if k != "sha256"} | {"status":status})
        return {"source": urlsplit(self.origin).hostname or "", "items": items}

    async def _download(self, key: str) -> bytes:
        if not self.origin:
            return self._read(self.depot, key)
        limit = self.catalog[key]["bytes"]
        url = f"{self.origin}/{key}.mglpack"
        data = bytearray()
        try:
            async with asyncio.timeout(25), AsyncClient(timeout=Timeout(12, connect=6),
                                                       follow_redirects=False, trust_env=False) as client:
                async with client.stream("GET", url, headers={"Accept-Encoding": "identity"}) as response:
                    if response.status_code != 200 or response.headers.get("Content-Encoding", "identity") != "identity":
                        raise ValueError("资源包源没有提供完整文件。")
                    async for chunk in response.aiter_raw(chunk_size=8192):
                        if len(data) + len(chunk) > limit:
                            raise ValueError("下载超出图形包声明的大小。")
                        data.extend(chunk)
        except (TimeoutError, HTTPError):
            raise ValueError("下载失败，请检查网络后再试。") from None
        return bytes(data)

    async def change(self, key: str, install: bool) -> dict:
        if key not in self.catalog:
            raise ValueError("没有这个图形包。")
        async with self.lock:
            path = self.root / (key + ".mglpack")
            if self.root.is_symlink():
                raise ValueError("请检查图形包目录。")
            if not install:
                path.unlink(missing_ok=True)
            elif not self._installed(key):
                content = await self._download(key)
                self._verify(key, content)
                self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=self.root, delete_on_close=False) as dest:
                    dest.write(content)
                    dest.close()
                    os.replace(dest.name, path)
            return self.listing()
