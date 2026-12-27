"""在真实的临时 SQLite 文件上验证原子提交、旧版本升级、备份恢复和历史负载。"""

import asyncio
import sqlite3
from statistics import median
from time import perf_counter

import pytest
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app import backup
from app.main import app
from domain.figure_intent import HEADER
from domain.ports import RepositoryIntegrityError
from infra.db import get_db, init_db
from infra.repositories.figures import FigureRepository
from tests.http_helpers import new_region
from tests.merge_helpers import merge, two, watch
from tests.test_capsules import count, new_capsule
from tests.test_inline_figures import VIEW, change, chat, fence, figures, key, response, route


TABLES = ("inline_figures", "inline_figure_versions", "inline_figure_edits")


async def counts():
    return [await count(name) for name in TABLES]


@pytest.mark.parametrize("target", ["insert", "update"])
async def test_rollback_figures_and_assistant_together(client, monkeypatch, target):
    node = (await new_region(client))["rootNodeId"]
    opts = {"request_id": key()}
    if target == "update":
        await chat(client, node, "梯度下降")
        original, = await figures(client, node)
        opts["figure"] = {"id": original["id"], "revision": 1}
        output = fence("patch", params={"rate": .5})
    else:
        output = fence("gradient") + fence("neural")
    response("轨迹。" + output + "继续。")
    before, rows = await figures(client, node), await counts()
    original_fn = getattr(FigureRepository, target)

    async def fail_after_write(*args, **kwargs):
        await original_fn(*args, **kwargs)
        raise RepositoryIntegrityError("原始语句与参数不应落到客户端")

    with monkeypatch.context() as patch:
        patch.setattr(FigureRepository, target, fail_after_write)
        bad = await chat(client, node, "梯度下降，学习率设成 0.5", **opts)
    assert "event: error" in bad.text and "原始语句" not in bad.text
    assert (await client.get(route(node) + "/messages")).json()[-1]["status"] == "interrupted"
    assert await counts() == rows and await figures(client, node) == before
    assert await count("generations") == 0
    success = await chat(client, node, "梯度下降，学习率设成 0.5", **opts)
    assert "event: done" in success.text
    assert await counts() == ([1, 2, 0] if target == "update" else [2, 2, 0])


@pytest.mark.parametrize("same", [True, False])
async def test_two_clients_racing_the_same_revision(client, same):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, "演示动态函数")
    record, = await figures(client, node)
    path = route(node) + "/figures/" + record["id"]
    first_id = key()
    first = change(client, path, 1, "save", state={"params": {"a": 2}}, requestId=first_id)
    second = change(client, path, 1, "save", state={"params": {"a": 2 if same else 3}}, requestId=first_id if same else key())
    both = await asyncio.gather(first, second)
    assert sorted(res.status_code for res in both) == ([200, 200] if same else [200, 409])
    final, = await figures(client, node)
    assert all(r.json() == final for r in both if r.status_code == 200)
    assert await counts() == [1, 2, 1]


async def test_merge_freezes_manual_writes_but_keeps_read_access(client):
    reg, a, b = await two(client)
    await chat(client, a, "结合步长讲梯度下降")
    original, = await figures(client, a)
    await merge(client, reg, a, b)
    path = route(a) + "/figures/" + original["id"]
    assert (await change(client, path, 1, "save", state={})).status_code == 409
    assert (await chat(client, a, "怎么调整", figure={"id": original["id"], "revision": 1})).status_code == 409
    assert await figures(client, a) == [original]
    assert (await client.get(path + "/versions")).status_code == 200


async def test_capsule_keeps_figures_across_adoption_and_return(client):
    capsule = await new_capsule(client)
    node = capsule["id"]
    region = await new_region(client)
    await chat(client, node, "演示太阳系")
    record, = await figures(client, node)
    adopted = await client.post(f"/api/v1/capsules/{node}/adopt", json={"regionId": region["id"], "x": 4, "y": 1})
    assert adopted.status_code == 200
    path = route(node) + "/figures"
    assert (await client.get(path, params={"regionId": capsule["regionId"]})).status_code == 404
    assert (await client.get(path, params={"regionId": region["id"]})).json() == [record]
    updated = await change(client, path + "/" + record["id"], 1, "save", state={"params": {"velocity": 1.1}})
    undo = await client.post(route(node) + "/return-to-capsules", json={
        "expectedVersion": adopted.json()["adoptionVersion"], "requestId": key(),
    })
    assert undo.status_code == 200
    assert (await client.get(path, params={"regionId": region["id"]})).status_code == 404
    assert (await client.get(path, params={"regionId": capsule["regionId"]})).json() == [updated.json()]
    assert (await client.delete("/api/v1/capsules/" + node)).status_code == 200
    assert await counts() == [0, 0, 0]


async def test_backup_restores_versions_and_cleanup_detects_legacy_deletions(client, tmp_path):
    region = await new_region(client)
    node = region["rootNodeId"]
    await chat(client, node, "动态函数演示")
    record, = await figures(client, node)
    path = route(node) + "/figures/" + record["id"]
    request_id = key()
    state = {"params": {"a": 3.2}, "view": VIEW, "time": .5, "step": 12}
    await change(client, path, 1, "draft", state=state, requestId=request_id)
    await chat(client, node, "把 a 改成 5", figure={"id": record["id"], "revision": 2})
    assert await counts() == [1, 3, 1]
    saved = backup.back_up(tmp_path / "api.db", tmp_path / "saved.db")
    assert (await client.delete("/api/v1/regions/" + region["id"])).status_code == 200
    assert (await client.get(path + "/versions")).status_code == 404 and await counts() == [0, 0, 0]
    restored = tmp_path / "test-restore.db"
    backup.restore(restored, saved)
    engine = create_async_engine(f"sqlite+aiosqlite:///{restored}")
    try:
        await init_db(engine)
        await init_db(engine)
        async with AsyncSession(engine) as session:
            store = FigureRepository(session)
            original, = await store.list_for(node)
            assert original.id == record["id"] and original.version == 3 and original.state["params"]["a"] == 5
            assert original.spec == record["spec"] and len(original.anchors) == 2
            assert await store.fingerprint(original.id, request_id)
            assert (await store.versions(original))[1].state == state
        with sqlite3.connect(restored) as raw:
            raw.execute("DELETE FROM nodes")
        await init_db(engine)
        with sqlite3.connect(restored) as raw:
            assert all(raw.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0 for table in TABLES)
    finally:
        await engine.dispose()


async def test_upgrading_a_database_without_figure_tables_is_repeatable(client, tmp_path):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, "原有回答", figures="off")
    path = backup.back_up(tmp_path / "api.db", tmp_path / "old.db")
    with sqlite3.connect(path) as raw:
        for table in TABLES:
            raw.execute(f"DROP TABLE {table}")
        before = raw.execute("SELECT * FROM messages ORDER BY seq").fetchall()
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    try:
        for _ in range(2):
            await init_db(engine)
        with sqlite3.connect(path) as raw:
            assert all(raw.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0 for table in TABLES)
            assert raw.execute("SELECT * FROM messages ORDER BY seq").fetchall() == before
    finally:
        await engine.dispose()


async def test_many_figures_use_a_constant_number_of_history_queries(client):
    node = (await new_region(client))["rootNodeId"]
    templates = [
        fence("gradient"), fence("solar"), fence("fourier"), fence("neural"),
        fence("network", nodes=["知识", "模型"], edges=[[0, 1]]), fence("function"),
        fence("algorithm", values=[4, 2, 1, 5]), fence("chart", values=[2, 1, 5, 3]),
    ]
    model = watch({HEADER: "段落".join(templates)})
    durations = []
    for i in range(16):
        started = perf_counter()
        assert "event: done" in (await chat(client, node, f"对比实验 {i}")).text
        durations.append((perf_counter() - started) * 1000)
    rows = await figures(client, node)
    assert len(rows) == len({r["id"] for r in rows}) == 128
    assert len({r["anchors"][0]["messageId"] for r in rows}) == 16
    calls = len(model.seen)
    path = route(node) + "/figures/" + rows[-1]["id"]
    saves = []
    for i in range(20):
        started = perf_counter()
        assert (await change(client, path, i + 1, "save", state={"params": {"scale": 1 + i / 40}})).status_code == 200
        saves.append((perf_counter() - started) * 1000)
    timings, queries = [], []

    def capture(_conn, _cursor, sql, _params, _context, _many):
        if "inline_figure" in sql:
            queries.append(sql)

    async for db in app.dependency_overrides[get_db]():
        engine = db.bind.sync_engine
        event.listen(engine, "before_cursor_execute", capture)
        try:
            for _ in range(10):
                started = perf_counter()
                history = await figures(client, node)
                timings.append((perf_counter() - started) * 1000)
                assert len(history) == 128 and history[-1]["version"] == 21
        finally:
            event.remove(engine, "before_cursor_execute", capture)
    assert len(queries) <= 20 and len(model.seen) == calls
    print(f"\nHTTP + SQLite · 16 rounds × 8 figures, median in ms · create round {median(durations):.2f}, "
          f"local save {median(saves):.2f}, read all {median(timings):.2f} · figure queries per read {len(queries) / 10:g}")


@pytest.mark.parametrize("column,malformed", [
    ("state", '{"params":{"rate":"本机私密内容"}}'),
    ("state", '{"extra":["注入上文"]}'),
    ("spec", '{"kind":"custom","js":"window.open(1);"}'),
    ("spec", '{"kind":"function","expression":"本机公式()"}'),
    ("spec", '{"kind":"gradient","extra":"本机私密内容"}'),
    ("version", 99),
    ("revision", "not-a-number"),
])
async def test_damaged_backup_rows_never_cross_the_model_boundary(client, tmp_path, column, malformed):
    node = (await new_region(client))["rootNodeId"]
    response("图一。" + fence("gradient") + "图二。" + fence("fourier"))
    await chat(client, node, "演示梯度下降")
    corrupt, healthy = await figures(client, node)
    with sqlite3.connect(tmp_path / "api.db") as db:
        db.execute(f"UPDATE inline_figures SET {column} = ? WHERE id = ?", (malformed, corrupt["id"]))
    assert await figures(client, node) == [healthy]
    watcher = watch()
    focus = {"id": corrupt["id"], "revision": 1}
    result = await chat(client, node, "学习率提高一倍", figure=focus)
    assert result.status_code == 404 and not watcher.seen


async def test_malformed_archive_does_not_replace_valid_live_state(client, tmp_path):
    node = (await new_region(client))["rootNodeId"]
    await chat(client, node, "演示三维太阳系")
    row, = await figures(client, node)
    path = route(node) + "/figures/" + row["id"]
    saved = await change(client, path, 1, "save", state={"params": {"earthMass": 2}})
    with sqlite3.connect(tmp_path / "api.db") as db:
        db.execute("UPDATE inline_figure_versions SET state = ? WHERE version=1", ('{"params":{"unknown":1}}',))
    assert (await client.get(path + "/versions")).status_code == 422
    assert (await change(client, path, 2, "restore", version=1)).status_code == 422
    assert await figures(client, node) == [saved.json()]
    assert await counts() == [1, 2, 1]
