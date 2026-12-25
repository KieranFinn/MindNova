"""自动更新：检查、下载、核对。用本机上的假发布页，不联网。"""

import asyncio
import hashlib
import importlib.util
import json

import httpx2
import pytest
import pytest_asyncio

from app.config import ROOT_DIR, VERSION, Settings
from app.deps import get_update_service
from app.main import app
from domain.update import UpdateError, is_newer
from infra import update_source
from infra.update_source import WebUpdateSource, source_for
from services.update_service import UpdateService

_spec = importlib.util.spec_from_file_location("release_manifest", ROOT_DIR / "scripts" / "release_manifest.py")
release_manifest = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(release_manifest)

SITE = "https://example.test"
PACKAGE = b"new version " * 5000


class Site:
    """假的发布页。测试改它的字段，来模拟各种出错。"""

    def __init__(self):
        self.version, self.body, self.sha256 = "1.10", PACKAGE, hashlib.sha256(PACKAGE).hexdigest()
        self.url, self.broken, self.asked = f"{SITE}/new.zip", False, []
        self.release = asyncio.Event()
        self.release.set()

    async def answer(self, request: httpx2.Request) -> httpx2.Response:
        self.asked.append(request)
        if self.broken:
            raise httpx2.ConnectError("no network")
        if request.url.path == "/latest.json":
            package = {"url": self.url, "size": len(PACKAGE), "sha256": self.sha256}
            return httpx2.Response(200, json={"version": self.version, "notes": "改好了", "packages": {"mac": package}})

        async def pieces():
            half = len(self.body) // 2
            yield self.body[:half]
            await self.release.wait()
            yield self.body[half:]

        return httpx2.Response(200, content=pieces())


@pytest.fixture
def site(monkeypatch):
    fake = Site()
    monkeypatch.setattr(
        WebUpdateSource, "_client", staticmethod(lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(fake.answer)))
    )
    return fake


@pytest.fixture
def service(site, tmp_path):
    return UpdateService(source_for(f"{SITE}/latest.json", "mac", tmp_path / "updates"), "1.9")


@pytest_asyncio.fixture
async def client():
    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url="http://test") as client:
        yield client
    app.dependency_overrides.clear()


async def finished(service: UpdateService):
    async with asyncio.timeout(5):
        while service.status().stage == "downloading":
            await asyncio.sleep(0.005)
    return service.status()


@pytest.mark.parametrize(("candidate", "current", "newer"), [
    ("1.10", "1.9", True), ("2", "1.9.9", True), ("1.0.1", "1.0", True),
    ("1.0", "1", False), ("1.9", "1.10", False), ("1.1", "1.1", False),
    ("1.1.001", "1.1", True), ("1.1.010", "1.1.009", True), ("1.2", "1.1.099", True), ("1.1", "1.1.001", False),
    ("最新", "1.0", False), ("2.0-beta", "1.0", False), ("2.0", "", False),
])
def test_versions_are_compared_as_numbers(candidate, current, newer):
    assert is_newer(candidate, current) is newer


async def test_a_new_version_is_downloaded_checked_and_left_for_the_window_to_install(service, site, tmp_path):
    status = await service.check()
    assert (status.stage, status.latest, status.notes) == ("available", "1.10", "改好了")
    site.release.clear()
    assert (await service.start_download()).stage == "downloading"
    async with asyncio.timeout(5):
        while service.status().progress < 40:
            await asyncio.sleep(0.005)
    assert not (tmp_path / "updates" / "update.zip").exists(), "没下载完之前，不能让外壳看到"
    assert (await service.check()).stage == "downloading", "下载时再检查，不能打断它"
    site.release.set()
    assert (await finished(service)).stage == "ready"
    assert (tmp_path / "updates" / "update.zip").read_bytes() == PACKAGE
    assert [path.name for path in (tmp_path / "updates").iterdir()] == ["update.zip"]


async def test_nothing_about_the_user_is_sent(service, site):
    await service.check()
    await service.start_download()
    await finished(service)
    assert [(request.method, str(request.url)) for request in site.asked] == [
        ("GET", f"{SITE}/latest.json"), ("GET", f"{SITE}/new.zip"),
    ]
    assert all(not request.content and "cookie" not in request.headers for request in site.asked)


@pytest.mark.parametrize("body", [PACKAGE[:-1], PACKAGE + b"x", b"X" + PACKAGE[1:]])
async def test_a_package_that_does_not_match_is_thrown_away(service, site, tmp_path, body):
    site.body = body
    await service.check()
    await service.start_download()
    status = await finished(service)
    assert status.stage == "available" and "对不上" in status.message
    assert list((tmp_path / "updates").iterdir()) == []
    site.body = PACKAGE
    await service.start_download()
    assert (await finished(service)).stage == "ready", "应该可以重试"


async def test_a_dropped_connection_can_be_retried(service, site):
    await service.check()
    site.broken = True
    await service.start_download()
    status = await finished(service)
    assert status.stage == "available" and "断开" in status.message
    with pytest.raises(UpdateError, match="检查网络"):
        await service.check()


async def test_the_package_must_come_from_the_same_place_as_the_manifest(service, site):
    site.url = "https://elsewhere.test/new.zip"
    with pytest.raises(UpdateError, match="地址不对"):
        await service.check()
    with pytest.raises(UpdateError):
        await service.start_download()
    assert [request.url.path for request in site.asked] == ["/latest.json"] * 2


async def test_downloading_still_works_after_the_engine_restarted(service, site):
    await service.start_download()
    assert (await finished(service)).stage == "ready"
    site.version = "1.9"
    fresh = UpdateService(service._source, "1.9")
    assert (await fresh.start_download()).stage == "none"


async def test_a_finished_download_is_reused_and_removed_once_installed(service, site, tmp_path):
    await service.check()
    await service.start_download()
    await finished(service)
    again = UpdateService(source_for(f"{SITE}/latest.json", "mac", tmp_path / "updates"), "1.9")
    assert (await again.check()).stage == "ready"
    updated = UpdateService(source_for(f"{SITE}/latest.json", "mac", tmp_path / "updates"), "1.10")
    assert (await updated.check()).stage == "none"
    assert list((tmp_path / "updates").iterdir()) == []


async def test_quitting_stops_the_download(service, site, tmp_path):
    await service.check()
    site.release.clear()
    await service.start_download()
    await asyncio.sleep(0.02)
    await service.close()
    assert service.status().stage == "available"
    assert list((tmp_path / "updates").iterdir()) == []


async def test_only_the_mac_and_windows_apps_ever_check(client, tmp_path):
    assert Settings().update_platform == ""
    assert source_for(SITE, "", tmp_path) is source_for(SITE, "android", tmp_path) is None
    status = (await client.get("/api/v1/update")).json()
    assert (status["supported"], status["current"], status["stage"]) == (False, VERSION, "none")
    assert (await client.post("/api/v1/update/check")).status_code == 422
    assert (await client.post("/api/v1/update/download")).status_code == 422


async def test_the_whole_way_through_the_api(client, service):
    app.dependency_overrides[get_update_service] = lambda: service
    assert (await client.post("/api/v1/update/check")).json()["latest"] == "1.10"
    assert (await client.post("/api/v1/update/download")).json()["stage"] == "downloading"
    await finished(service)
    assert (await client.get("/api/v1/update")).json()["stage"] == "ready"


def test_the_manifest_made_at_release_is_what_the_app_reads(tmp_path, monkeypatch, site):
    for name in ("MindNova-Mac.zip", "MindNova-Windows.exe"):
        (tmp_path / name).write_bytes(name.encode())
    manifest = json.loads(release_manifest.make(tmp_path, VERSION))
    assert manifest["version"] == VERSION and manifest["notes"]
    assert set(manifest["packages"]) == set(update_source.FILES)
    for package in manifest["packages"].values():
        name = package["url"].rsplit("/", 1)[1]
        assert package["url"].endswith(f"/releases/download/v{VERSION}/{name}")
        assert package["sha256"] == hashlib.sha256(name.encode()).hexdigest()
        assert package["size"] == len(name)
        assert update_source.origin_of(package["url"]) == update_source.origin_of(Settings().update_url)


def test_this_version_says_what_changed():
    assert VERSION == (ROOT_DIR / "VERSION").read_text(encoding="utf-8").strip()
    assert release_manifest.notes_for(VERSION)
