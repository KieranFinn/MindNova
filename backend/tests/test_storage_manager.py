"""存储统计与导出后清理。只操作当前用例的临时数据库。"""
import sqlite3
from contextlib import closing
from types import SimpleNamespace

import pytest

from app import backup
from infra.repositories import storage
from tests.http_helpers import ask, new_region
from tests.test_capsules import new_capsule


async def usage(client):
    result = await client.get("/api/v1/settings/storage?usage=true")
    assert result.status_code == 200 and "no-store" in result.headers["cache-control"]
    return result.json()["usage"]


async def test_size_tracks_owned_records_not_capsules_models_or_other_files(client, tmp_path):
    initial = await usage(client)
    assert initial["regions"] == [] and initial["regionBytes"] == 0
    assert initial["databaseBytes"] == (tmp_path / "api.db").stat().st_size
    assert initial["journalBytes"] >= 0
    a = await new_region(client, "明细")
    await ask(client, a["rootNodeId"], "不应回显的文本" * 20)
    first = await usage(client)
    assert "不应回显" not in str(first)
    item, = first["regions"]
    assert (item["id"], item["nodes"], item["messages"]) == (a["id"], 1, 2)
    assert item["bytes"] > len(("不应回显的文本" * 20).encode())
    capsule = await new_capsule(client)
    await ask(client, capsule["id"], "独立对话不计入区域")
    for folder in ("models", "backups"):
        target = tmp_path / folder
        target.mkdir()
        (target / "sample").write_bytes(b"abc")
    assert (await usage(client))["regions"] == [item]
    await new_region(client, "小区域")
    final = await usage(client)
    assert final["modelBytes"] == final["backupBytes"] == 3
    assert final["regions"][0] == item
    assert final["regionBytes"] == sum(r["bytes"] for r in final["regions"])
    assert len(final["regions"]) == 2


async def test_rejects_same_size_edit_and_running_work_in_the_write_transaction(client, tmp_path):
    a = await new_region(client, "记录")
    url = "/api/v1/regions/" + a["id"]
    await ask(client, a["rootNodeId"], "一份问题")
    item, = (await usage(client))["regions"]
    with closing(sqlite3.connect(tmp_path / "api.db")) as db, db:
        db.execute("UPDATE messages SET content='二份问题' WHERE role='user'")
    changed, = (await usage(client))["regions"]
    assert changed["revision"] != item["revision"] and changed["bytes"] == item["bytes"]
    for obsolete, status in ((item["revision"], 409), ("", 422), ("invalid", 422)):
        assert (await client.delete(url, params={"expectedRevision": obsolete})).status_code == status
    with closing(sqlite3.connect(tmp_path / "api.db")) as db, db:
        db.execute("INSERT INTO generations VALUES (?, 'running', CURRENT_TIMESTAMP)", (a["rootNodeId"],))
    busy, = (await usage(client))["regions"]
    assert busy["busy"]
    assert (await client.delete(url, params={"expectedRevision": busy["revision"]})).status_code == 409
    assert (await usage(client))["regions"] == [busy]


async def test_clear_only_backed_up_region_then_restore_to_a_separate_database(client, tmp_path):
    a = await new_region(client, "甲")
    b = await new_region(client, "乙")
    capsule = await new_capsule(client)
    await ask(client, a["rootNodeId"], "原来的提问")
    await ask(client, b["rootNodeId"], "继续保留")
    with closing(sqlite3.connect(tmp_path / "api.db")) as db, db:
        for area in (a, b):
            db.execute("INSERT INTO knowledge_points(id, region_id, content) VALUES (?, ?, '旧资料')", (area["id"], area["id"]))
    items = {r["name"]: r for r in (await usage(client))["regions"]}
    saved = backup.back_up(tmp_path / "api.db", tmp_path / "saved.db")
    assert {r["name"]: r for r in (await usage(client))["regions"]} == items
    await ask(client, b["rootNodeId"], "别的区域有新消息也没关系")
    url = "/api/v1/regions/" + a["id"]
    result = await client.delete(url, params={"expectedRevision": items["甲"]["revision"]})
    assert result.json() == {"status": "ok", "nodeIds": [a["rootNodeId"]]}
    left, = (await usage(client))["regions"]
    assert left["id"] == b["id"] and left["messages"] == 4
    assert (await client.get("/api/v1/capsules")).json()[0]["id"] == capsule["id"]
    assert (await client.delete(url, params={"expectedRevision": items["甲"]["revision"]})).status_code == 422
    copy = tmp_path / "restored.db"
    backup.restore(copy, saved)
    for file, areas in ((tmp_path / "api.db", {b["id"]}), (copy, {a["id"], b["id"]})):
        with closing(sqlite3.connect(file)) as db:
            assert {r[0] for r in db.execute("SELECT region_id FROM knowledge_points")} == areas
            assert {r[0] for r in db.execute("SELECT id FROM regions")} == areas
            assert bool(db.execute("SELECT 1 FROM messages WHERE content='原来的提问'").fetchone()) == (file == copy)


@pytest.mark.parametrize("blocked", ["", "disk", "busy"])
async def test_space_is_returned_or_reused_without_failing_the_delete(client, tmp_path, monkeypatch, blocked):
    a = await new_region(client, "占用较大")
    b = await new_region(client, "保留")
    path = tmp_path / "api.db"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("INSERT INTO knowledge_points(id, region_id, content) VALUES ('a', ?, ?)",
                   (a["id"], "说明" * 100_000))
        if blocked == "busy":
            db.execute("INSERT INTO generations VALUES (?, 'running', CURRENT_TIMESTAMP)", (b["rootNodeId"],))
    if blocked == "disk":
        monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: SimpleNamespace(free=1))
    original = await usage(client)
    target, kept = original["regions"]
    saved = backup.back_up(path, tmp_path / "saved.db")
    result = await client.delete("/api/v1/regions/" + a["id"], params={"expectedRevision": target["revision"]})
    assert result.status_code == 200
    report = await usage(client)
    assert report["regions"] == [kept] and report["regionBytes"] == kept["bytes"]
    if blocked:
        assert report["reusableBytes"] > 500_000
    else:
        assert report["reusableBytes"] == 0
        assert report["databaseBytes"] + 500_000 < saved.stat().st_size
    for file in (path, saved):
        with closing(sqlite3.connect(file)) as db:
            assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            assert db.execute("SELECT count(*) FROM knowledge_points").fetchone() == (int(file == saved),)
