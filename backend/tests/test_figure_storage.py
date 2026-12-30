"""合成问答经图解接口建图。临时 SQLite 文件核对提交、升级、备份恢复和历史负载。"""

import asyncio
import json
import sqlite3
from contextlib import closing
from statistics import median
from time import perf_counter
from unittest.mock import patch

import pytest
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app import backup
from app.deps import get_llm_client, get_model_profiles
from app.main import app
from domain.figure_blocks import ANSWER_SLOT
from domain.figure_specs import normalize
from domain.figures import Anchor, Figure
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from domain.ports import RepositoryIntegrityError
from infra.db import get_db, init_db
from infra.repositories.figures import FigureRepository
from tests.http_helpers import ask, new_region
from tests.merge_helpers import merge, two, watch
from tests.test_capsules import count, new_capsule
from tests.test_inline_figures import VIEW, change, chat, fence, figures, key, response, route


TABLES = ("inline_figures", "inline_figure_versions", "inline_figure_edits")
SCENE = {
    "kind": "scene", "title": "匀速直线运动", "guide": "调节速度，观察同一时刻的位置。", "duration": 4,
    "controls": [{"key": "speed", "label": "速度", "min": 0.1, "max": 6, "initial": 1}],
    "objects": [{"id": "origin", "name": "原点", "type": "sphere"},
               {"id": "marker", "name": "移动标记", "type": "sphere", "pos": ["speed*t", 0, 0]}],
    "readings": [{"label": "位移", "value": "speed*t", "unit": "米"}],
}
FLOW = {"kind": "flow", "title": "位移的计算", "nodes": ["确认初始位置", "计算位移"], "edges": [[0, 1]]}
CASE = {
    "given": "小车从原点出发，每秒前进1米，观察2秒。", "aim": "求两秒后的位移",
    "steps": [
        {"at": 0, "focus": ["origin"], "title": "观察原点", "clue": "原点", "why": "起点的横坐标为零", "result": "初始位置为0米",
         "reject": [{"label": "非零偏移", "reason": "原点出发不需要额外偏移"}]},
        {"at": 1, "focus": ["marker"], "title": "经过一秒", "clue": "每秒前进1米", "why": "速度与经过的时间相乘", "result": "位移1米",
         "reject": [{"label": "位移为零", "reason": "已经经过一秒且速度为正"}]},
        {"at": 2, "focus": ["marker"], "title": "经过两秒", "clue": "2秒", "why": "连续两秒都以相同速度前进", "result": "位移2米",
         "reject": [{"label": "位移1米", "reason": "那只是第一秒的位移"}]},
    ],
}


class Plans:
    """只提供一次结构化回答。审图、案例验证、锚点和提交均使用正式入口。"""
    def __init__(self):
        self.calls = []

    async def chat_stream(self, messages, json_output=False):
        body = json.loads(messages[1]["content"])
        self.calls.append(body)
        assert "每秒前进1米" in body["target"]["answer"]
        assert "figure" not in body and "mel" in messages[0]["content"]
        result = {**SCENE, "review": "已检查时间、速度和位移单位。", "mel": CASE}
        yield json.dumps(result, ensure_ascii=False)


async def source(client, node, region, *, first=True):
    with patch.dict(app.dependency_overrides):
        response("取1秒为时间步长，小车从原点出发，每秒前进1米。2秒后的位移为2米。")
        answer = await ask(client, node, "按 1 秒的时间步长取样，怎样算出匀速小车的位移？")
    assert answer["status"] == "completed" and (not first or await figures(client, node) == [])
    return {"requestId": key(), "regionId": region, "messageId": answer["id"], "revision": answer["revision"], "modelVersion": 0}


async def illustrate(client, node, body, plans):
    # 只让服务看到一个可用的本机配置。模型传输层始终由本进程的 Plans 替换。
    offline = ModelProfiles.single(ModelSettings("openai", "fixture", "http://127.0.0.1:1"))
    with patch.dict(app.dependency_overrides, {get_llm_client: lambda: plans, get_model_profiles: lambda: offline}):
        return await client.post(route(node) + "/illustrations", json=body)


async def lesson(client, base, figure, region, model, part="story", *, ok=True):
    """用户点了才做的那几件事：补写讲解、预测题、关联练习、重建。"""
    offline = ModelProfiles.single(ModelSettings("openai", "fixture", "http://127.0.0.1:1"))
    body = {"requestId": key(), "regionId": region, "modelVersion": 0, "figureRevision": figure["revision"]}
    with patch.dict(app.dependency_overrides, {get_llm_client: lambda: model, get_model_profiles: lambda: offline}):
        reply = await client.post(f"{base}/{figure['id']}/lesson?part={part}", json=body)
    if ok:
        assert reply.status_code == 200, reply.text
        return reply.json()
    return reply


async def draw(client, node, region, *, first=True):
    body = await source(client, node, region, first=first)
    plans = Plans()
    saved = await illustrate(client, node, body, plans)
    assert saved.status_code == 200, saved.text
    assert saved.json()["anchors"] == [{"messageId": body["messageId"], "slot": ANSWER_SLOT, "version": 1}]
    assert saved.json()["spec"]["walk"]["steps"][-1]["result"] == "位移2米"
    assert (await illustrate(client, node, body, plans)).json() == saved.json()
    assert len(plans.calls) == 1


async def counts():
    return [await count(name) for name in TABLES]


async def test_rollback_figure_and_activity_together(client, monkeypatch):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client, node, region["id"])
    before = (await client.get(route(node) + "/messages")).json()
    insert = FigureRepository.insert
    plans = Plans()
    written = []

    async def fail_after_both(*args, **kwargs):
        await insert(*args, **kwargs)
        written.append(args[1].kind)
        raise RepositoryIntegrityError("原始语句与参数不应落到客户端")

    with monkeypatch.context() as failure:
        failure.setattr(FigureRepository, "insert", fail_after_both)
        bad = await illustrate(client, node, body, plans)
    assert written == ["scene"] and bad.status_code == 409 and "原始语句" not in bad.text
    assert (await client.get(route(node) + "/messages")).json() == before
    assert await counts() == [0, 0, 0] and await count("study_facts") == await count("generations") == 0
    retry = await illustrate(client, node, body, plans)
    assert retry.status_code == 200, retry.text
    assert [r["anchors"][0]["slot"] for r in await figures(client, node)] == [ANSWER_SLOT]
    assert await counts() == [1, 1, 0] and await count("study_facts") == 1


async def test_rollback_patch_and_assistant_together(client, monkeypatch):
    region = await new_region(client)
    node = region["rootNodeId"]
    await draw(client, node, region["id"])
    original, = await figures(client, node)
    opts = {"request_id": key(), "figure": {"id": original["id"], "revision": 1}}
    response("速度已更新。" + fence("patch", params={"speed": 0.5}))
    update = FigureRepository.update

    async def fail_after_write(*args, **kwargs):
        await update(*args, **kwargs)
        raise RepositoryIntegrityError("原始语句与参数不应落到客户端")

    with monkeypatch.context() as failure:
        failure.setattr(FigureRepository, "update", fail_after_write)
        bad = await chat(client, node, "速度设成 0.5", **opts)
    assert "event: error" in bad.text and "原始语句" not in bad.text
    assert (await client.get(route(node) + "/messages")).json()[-1]["status"] == "interrupted"
    assert await counts() == [1, 1, 0] and await figures(client, node) == [original]
    assert await count("generations") == 0 and await count("study_facts") == 1
    success = await chat(client, node, "速度设成 0.5", **opts)
    assert "event: done" in success.text
    assert await counts() == [1, 2, 0] and await count("study_facts") == 2


@pytest.mark.parametrize("same", [True, False])
async def test_two_clients_racing_the_same_revision(client, same):
    region = await new_region(client)
    node = region["rootNodeId"]
    await draw(client, node, region["id"])
    record, = await figures(client, node)
    path = route(node) + "/figures/" + record["id"]
    first_id = key()
    first = change(client, path, 1, "draft", state={"params": {"speed": 2}}, requestId=first_id)
    second = change(client, path, 1, "draft", state={"params": {"speed": 2 if same else 3}}, requestId=first_id if same else key())
    both = await asyncio.gather(first, second)
    assert sorted(res.status_code for res in both) == ([200, 200] if same else [200, 409])
    final, = await figures(client, node)
    assert all(r.json() == final for r in both if r.status_code == 200)
    assert await counts() == [1, 1, 1]


async def test_merge_freezes_manual_writes_but_keeps_read_access(client):
    reg, a, b = await two(client)
    await draw(client, a, reg)
    original, = await figures(client, a)
    await merge(client, reg, a, b)
    path = route(a) + "/figures/" + original["id"]
    assert (await change(client, path, 1, "draft", state={})).status_code == 409
    assert (await chat(client, a, "怎么调整", figure={"id": original["id"], "revision": 1})).status_code == 409
    assert await figures(client, a) == [original]
    assert (await client.get(path + "/versions")).status_code == 404


async def test_capsule_keeps_figures_across_adoption_and_return(client):
    capsule = await new_capsule(client)
    node = capsule["id"]
    region = await new_region(client)
    await draw(client, node, capsule["regionId"])
    record, = await figures(client, node)
    adopted = await client.post(f"/api/v1/capsules/{node}/adopt", json={"regionId": region["id"], "x": 4, "y": 1})
    assert adopted.status_code == 200
    path = route(node) + "/figures"
    assert (await client.get(path, params={"regionId": capsule["regionId"]})).status_code == 404
    assert (await client.get(path, params={"regionId": region["id"]})).json() == [record]
    updated = await change(client, path + "/" + record["id"], 1, "draft", state={"params": {"speed": 1.1}})
    undo = await client.post(route(node) + "/return-to-capsules", json={
        "expectedVersion": adopted.json()["adoptionVersion"], "requestId": key(),
    })
    assert updated.status_code == 200
    assert undo.status_code == 200, undo.text
    assert (await client.get(path, params={"regionId": region["id"]})).status_code == 404
    assert (await client.get(path, params={"regionId": capsule["regionId"]})).json() == [updated.json()]
    assert (await client.delete("/api/v1/capsules/" + node)).status_code == 200
    assert await counts() == [0, 0, 0]


@pytest.mark.parametrize("old_versions", [False, True])
async def test_backup_restores_latest_and_anchors_and_cleanup_detects_legacy_deletions(client, tmp_path, old_versions):
    region = await new_region(client)
    node = region["rootNodeId"]
    await draw(client, node, region["id"])
    record, = await figures(client, node)
    path = route(node) + "/figures/" + record["id"]
    request_id = key()
    state = {"params": {"speed": 3.2}, "view": VIEW, "time": .5, "step": 12}
    assert (await change(client, path, 1, "draft", state=state, requestId=request_id)).status_code == 200
    response("已将速度增加到 5。" + fence("patch", params={"speed": 5}))
    result = await chat(client, node, "把速度改成 5", figure={"id": record["id"], "revision": 2})
    assert "event: done" in result.text
    assert await counts() == [1, 2, 1]
    saved = backup.back_up(tmp_path / "api.db", tmp_path / "saved.db")
    with closing(sqlite3.connect(saved)) as raw, raw:
        raw.execute("UPDATE inline_figure_versions SET state='OLD'")
        raw.execute("""INSERT INTO inline_figure_versions(figure_id,version,source,state)
            SELECT id,3,'snapshot','OBSOLETE' FROM inline_figures""")
        if not old_versions:
            raw.execute("UPDATE inline_figure_versions SET spec='SECRET'")
    if old_versions:
        # 早期图解只在主表保存一份结构。删除空列模拟旧格式，保留三版现场、来源及操作编号。
        with closing(sqlite3.connect(saved)) as raw, raw:
            assert raw.execute("SELECT COUNT(spec) FROM inline_figure_versions").fetchone() == (0,)
            raw.execute("ALTER TABLE inline_figure_versions DROP COLUMN spec")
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
            assert original.id == record["id"] and original.version == 2 and original.state["params"]["speed"] == 5
            assert original.spec == record["spec"] and len(original.anchors) == 2
            assert await store.fingerprint(original.id, request_id)
            assert original.state == {**state, "params": {"speed": 5}}
            assert [a.version for a in original.anchors] == [1, 2]
            assert [a.slot for a in original.anchors] == [ANSWER_SLOT, 0]
        with closing(sqlite3.connect(restored)) as raw, raw:
            assert raw.execute("SELECT version,state,spec FROM inline_figure_versions ORDER BY version").fetchall() == [
                (1, "{}", None), (2, "{}", None),
            ]
            raw.execute("DELETE FROM nodes")
        await init_db(engine)
        with closing(sqlite3.connect(restored)) as raw, raw:
            assert all(raw.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0 for table in TABLES)
    finally:
        await engine.dispose()


async def test_upgrading_a_database_without_figure_tables_is_repeatable(client, tmp_path):
    node = (await new_region(client))["rootNodeId"]
    assert "event: done" in (await chat(client,node,"原有回答",figures="off")).text
    path = backup.back_up(tmp_path / "api.db", tmp_path / "old.db")
    with closing(sqlite3.connect(path)) as raw, raw:
        for table in TABLES:
            raw.execute(f"DROP TABLE {table}")
        before = raw.execute("SELECT * FROM messages ORDER BY seq").fetchall()
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    try:
        for _ in range(2):
            await init_db(engine)
        with closing(sqlite3.connect(path)) as raw, raw:
            assert all(raw.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0 for table in TABLES)
            assert raw.execute("SELECT * FROM messages ORDER BY seq").fetchall() == before
    finally:
        await engine.dispose()


async def test_many_figures_use_a_constant_number_of_history_queries(client):
    node = (await new_region(client))["rootNodeId"]
    # 旧库可在一条回答中存 8 幅图。当前普通聊天即使收到完整围栏，也不会自动建图。
    templates = [
        SCENE, FLOW, {**FLOW, "kind": "network"}, {**FLOW, "kind": "tree"},
        *[{"kind": "chart", "values": [1, i], "labels": ["初始值", "观察值"]} for i in range(2, 6)],
    ]
    raw = "段落".join(fence(**template) for template in templates)
    model = watch({"": raw})
    durations = []
    for i in range(16):
        started = perf_counter()
        sent = await chat(client,node,f"对比实验 {i}")
        assert "event: done" in sent.text
        msg = (await client.get(route(node) + "/messages")).json()[-1]
        assert msg["content"] == raw and await count(TABLES[0]) == 8*i
        async for db in app.dependency_overrides[get_db]():
            for slot, template in enumerate(templates):
                row = Figure(key(), node, 1, 1, normalize(template), {}, (Anchor(msg["id"], slot, 1),))
                await FigureRepository(db).insert(row)
            await db.commit()
        durations.append((perf_counter() - started) * 1000)
    rows = await figures(client, node)
    assert len(rows) == len({r["id"] for r in rows}) == 128
    assert len({r["anchors"][0]["messageId"] for r in rows}) == 16
    calls = len(model.seen)
    assert calls == 16
    path = route(node) + "/figures/" + rows[-1]["id"]
    saves = []
    for i in range(20):
        started = perf_counter()
        assert (await change(client, path, i + 1, "draft", state={"params": {"scale": 1 + i / 40}})).status_code == 200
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
                assert len(history) == 128 and history[-1]["revision"] == 21 and history[-1]["version"] == 1
        finally:
            event.remove(engine, "before_cursor_execute", capture)
    assert 0 < len(queries) <= 20 and len(model.seen) == calls
    print(f"\nHTTP + SQLite · 16 rounds × 8 figures, median in ms · seed legacy round {median(durations):.2f}, "
          f"local save {median(saves):.2f}, read all {median(timings):.2f} · figure queries per read {len(queries) / 10:g}")


@pytest.mark.parametrize("column,malformed", [
    ("state", '{"params":{"speed":"本机私密内容"}}'),
    ("state", '{"extra":["注入上文"]}'),
    ("spec", '{"kind":"custom","js":"window.open(1);"}'),
    ("spec", '{"kind":"function","expression":"本机公式()"}'),
    ("spec", '{"kind":"scene","extra":"本机私密内容"}'),
    ("version", 99),
    ("revision", "not-a-number"),
])
async def test_damaged_backup_rows_never_cross_the_model_boundary(client, tmp_path, column, malformed):
    region = await new_region(client)
    node = region["rootNodeId"]
    await draw(client, node, region["id"])
    await draw(client, node, region["id"], first=False)
    corrupt, healthy = await figures(client, node)
    with closing(sqlite3.connect(tmp_path / "api.db")) as db, db:
        db.execute(f"UPDATE inline_figures SET {column} = ? WHERE id = ?", (malformed, corrupt["id"]))
    assert await figures(client, node) == [healthy]
    watcher = watch()
    focus = {"id": corrupt["id"], "revision": 1}
    result = await chat(client, node, "速度提高一倍", figure=focus)
    assert result.status_code == 404 and not watcher.seen


async def test_malformed_archive_does_not_replace_valid_live_state(client, tmp_path):
    region = await new_region(client)
    node = region["rootNodeId"]
    await draw(client, node, region["id"])
    row, = await figures(client, node)
    path = route(node) + "/figures/" + row["id"]
    saved = await change(client, path, 1, "draft", state={"params": {"speed": 2}})
    with closing(sqlite3.connect(tmp_path / "api.db")) as db, db:
        db.execute("UPDATE inline_figure_versions SET state = ? WHERE version=1", ('{"params":{"unknown":1}}',))
    assert (await client.get(path + "/versions")).status_code == 404
    assert (await change(client, path, 2, "restore", version=1)).status_code == 422
    assert await figures(client, node) == [saved.json()]
    assert await counts() == [1, 1, 1]
