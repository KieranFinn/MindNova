"""用临时 SQLite 和本进程 ASGI 检查本机研究映射，不触及真实资料或模型。"""
import asyncio
import json
from time import perf_counter

import pytest
from sqlalchemy import text

from app.main import app
from domain.ports import RepositoryIntegrityError
from infra.db import get_db, init_db
from infra.repositories.research_region import ResearchRegionRepository
from tests.http_helpers import new_region

BASE = "/api/v1/research"
REGIONS = "/api/v1/regions"
MAPPED = ["research_region_" + part for part in ("maps", "sections", "refs", "originals")]


@pytest.fixture(autouse=True)
def owner(monkeypatch):
    monkeypatch.setattr(app.state, "research_owner", True, raising=False)


async def counts(*tables):
    async for session in app.dependency_overrides[get_db]():
        return [await session.scalar(text(f"SELECT count(*) FROM {t}")) for t in tables]


async def seed(client, sid=None):
    step = 2 if sid else 1
    records = [{
        "id": f"entry{i}", "topic": "plant", "kind": "question", "title": "花盆位置",
        "summary": "私有条目摘录", "links": [{"rel": "extends", "to": "entry1"}] if i > 1 else [],
        "source": {"turn": i, "role": "user", "turnStartedAt": f"2026-01-0{i}T09:00:00Z", "excerpt": "放在哪一侧？"},
    } for i in ([4] if sid else [1, 2, 3])]
    doc = {"format": "mindnova-mtl", "version": "0.1", "sourceType": "external-dialogue",
           "streamId": "synthetic-plant", "visibility": "private", "title": "光照记录",
           "language": "zh", "topics": {"plant": "盆栽"}, "mode": "incremental",
           "batches": [{"batchId": f"batch{step}", "previous": "batch1" if sid else None,
                        "title": "窗边", "changes": records}]}
    data = {"document": doc, **({"stream": sid} if sid else {})}
    preview = (await client.post(BASE + "/preview", json=data)).json()
    applied = await client.post(BASE + "/apply", json={**data, "base": preview["base"],
        "preview": preview["preview"], "requestId": "apply" + str(step)})
    assert applied.status_code == 200, applied.text
    return applied.json()["id"]


def outline():
    return {"requestId": "project1", "revision": 1, "name": "阳台观察", "nodes": [
        {"key": "r", "parent": None, "title": "观察", "summary": "私有总览", "items": [], "sources": []},
        {"key": "a", "parent": "r", "title": "光照", "summary": "私有甲", "items": ["entry1"], "sources": ["u"]},
        {"key": "b", "parent": "r", "title": "水分", "summary": "私有乙", "items": ["entry1", "entry2"], "sources": ["v", "u"]},
    ], "sources": [
        {"key": "u", "turn": 1, "role": "user", "kind": "message", "text": "私有原文"},
        {"key": "v", "turn": 1, "role": "assistant", "kind": "progress", "text": "私有进展"},
    ]}


def url(result, node=None):
    return f"{BASE}/regions/{result['regionId']}/nodes/{node or result['rootId']}"


async def project(client, sid, body=None):
    result = await client.post(f"{BASE}/{sid}/region", json=body or outline())
    assert result.status_code == 200, result.text
    return result.json()


async def test_files_only_can_import_without_granting_access(client, monkeypatch):
    app.state.research_owner = False
    monkeypatch.setattr(app.state, "research_files", True, raising=False)
    sid = await seed(client)
    result = await project(client, sid)
    assert (await client.get(url(result))).json()["linked"]
    path = f"{REGIONS}/{result['regionId']}/nodes"
    assert sorted(n["researchCount"] for n in (await client.get(path)).json()) == [1, 1, 2]
    assert (await client.get(BASE)).json()["online"] is False
    for endpoint in (f"{sid}/connect", "connections/example", f"{sid}/sync"):
        assert (await client.post(f"{BASE}/{endpoint}", json={})).status_code == 404
    assert (await client.get(f"{BASE}/{sid}/sync")).status_code == 404
    assert await counts("research_connections") == [0]


async def test_read_scope_and_graph(client):
    sid = await seed(client)
    first, other = await asyncio.gather(project(client, sid), project(client, sid))
    assert first == other
    assert first == {"regionId": first["regionId"], "rootId": first["rootId"], "nodeCount": 3, "itemCount": 3, "sourceCount": 2}
    assert await counts(*MAPPED) == [1, 3, 3, 2]
    assert await counts("regions", "nodes", "links", "region_steps") == [1, 3, 2, 0]
    assert await counts("messages", "study_facts", "generations", "knowledge_cards", "operation_requests") == [0] * 5
    root = await client.get(url(first))
    assert root.headers["cache-control"] == "private, no-store"
    assert [item["id"] for item in root.json()["items"]] == ["entry3"]
    assert root.json()["head"] == "batch1" and root.json()["streamId"] == sid
    left, right = root.json()["children"]
    assert [left["title"], right["title"]] == ["光照", "水分"]
    child = (await client.get(url(first, right["id"]))).json()
    assert child["sources"] == outline()["sources"][::-1]
    assert child["items"][1]["links"] == [{"rel": "extends", "to": "entry1"}]
    path = f"{REGIONS}/{first['regionId']}"
    for endpoint in ("", "/nodes", "/timeline", "/export"):
        result = await client.get(path + endpoint)
        assert result.status_code == 200 and "私有" not in result.text
    nodes = (await client.get(path + "/nodes")).json()
    assert [n["id"] for n in nodes] == [first["rootId"], left["id"], right["id"]]
    assert [n["researchCount"] for n in nodes] == [1, 1, 2]
    for node in nodes[1:]:
        assert node["sources"] == [{"sourceId": first["rootId"], "kind": "lift", "through": None}]
        assert node["rounds"] == 0 and "knowledgeCount" not in node and not node["virtual"]
    another = await new_region(client, "其他")
    assert (await client.get(url(first, another["rootNodeId"]))).json() == {"linked": False}
    assert (await client.get(url({"regionId": another["id"], "rootId": first["rootId"]}))).json() == {"linked": False}
    app.state.research_owner = False
    outside = (await client.get(path + "/nodes")).json()
    assert all("researchCount" not in n for n in outside)
    assert (await client.get(url(first))).status_code == 404
    assert (await client.post(f"{BASE}/{sid}/region", json=outline())).status_code == 404


async def test_append_delete_and_withdraw(client):
    sid = await seed(client)
    result = await project(client, sid)
    node = (await client.get(url(result))).json()["children"][1]["id"]
    assert (await client.delete(f"/api/v1/nodes/{node}")).status_code == 200
    assert await counts(*MAPPED) == [1, 2, 1, 1]
    assert (await client.get(url(result, node))).json() == {"linked": False}
    await seed(client, sid)
    assert await project(client, sid) == result
    root = (await client.get(url(result))).json()
    assert root["nodeCount"] == 2 and root["sourceCount"] == 1
    assert root["head"] == "batch2" and root["revision"] == 2 and root["itemCount"] == 4
    assert [item["id"] for item in root["items"]] == ["entry3", "entry4"]
    after = await client.get(f"{REGIONS}/{result['regionId']}/nodes")
    # 已经删掉「水分」，光照保留原先一条，新增第四条只出现在根目录。
    assert [(n["title"], n["researchCount"]) for n in after.json()] == [("观察", 2), ("光照", 1)]
    assert after.headers["cache-control"] == "private, no-store"
    assert (await client.delete(f"{REGIONS}/{result['regionId']}")).status_code == 200
    assert await counts(*MAPPED, "research_streams") == [0, 0, 0, 0, 1]
    assert (await client.post(f"{BASE}/{sid}/region", json=outline())).status_code == 409
    second = await project(client, sid, {**outline(), "revision": 2})
    assert second["regionId"] != result["regionId"]
    assert (await client.post(f"{BASE}/{sid}/withdraw", json={"revision": 1})).status_code == 409
    assert (await client.get(url(second))).json()["linked"]
    assert (await client.post(f"{BASE}/{sid}/withdraw", json={"revision": 2})).status_code == 200
    assert (await client.get(url(second))).json() == {"linked": False}
    remaining = (await client.get(f"{REGIONS}/{second['regionId']}/nodes")).json()
    assert all("researchCount" not in n for n in remaining)
    assert await counts(*MAPPED, "research_streams", "regions", "nodes") == [0, 0, 0, 0, 0, 1, 3]


async def test_interrupted_import_and_retries(client, monkeypatch):
    sid = await seed(client)
    old = ResearchRegionRepository.create_map

    async def fail(*args):
        await old(*args)
        raise RepositoryIntegrityError("私有异常")

    with monkeypatch.context() as patch:
        patch.setattr(ResearchRegionRepository, "create_map", fail)
        response = await client.post(f"{BASE}/{sid}/region", json=outline())
        assert response.status_code == 409 and "私有" not in response.text
    assert await counts("regions", "nodes", "links", *MAPPED) == [0] * 7
    success = await project(client, sid)
    for edit in ({"requestId": "another"}, {"name": "内容变更"}):
        assert (await client.post(f"{BASE}/{sid}/region", json={**outline(), **edit})).status_code == 409
    assert await project(client, sid) == success
    assert await counts("regions", "nodes", "links", *MAPPED) == [1, 3, 2, 1, 3, 3, 2]


async def test_reject_invalid_before_writing(client):
    sid = await seed(client)
    path = f"{BASE}/{sid}/region"
    for change in (
        {"parent": "b"}, {"parent": "missing"}, {"key": "r"}, {"title": "花" * 21},
        {"sources": ["u"]}, {"sources": ["z"]}, {"items": ["entry1", "entry1"]},
        {"summary": "大" * 2001}, {"items": ["unrelated"]}, {"extra": "不接受"},
    ):
        data = outline()
        data["nodes"][2].update(change)
        assert (await client.post(path, json=data)).status_code == 422
    for change in ({"kind": "execute"}, {"role": "system"}, {"turn": True}, {"text": "光" * 40001}):
        data = outline()
        data["sources"][1].update(change)
        assert (await client.post(path, json=data)).status_code == 422
    data = outline()
    data["nodes"][1]["parent"] = "b"
    data["nodes"][2]["parent"] = "a"
    assert (await client.post(path, json=data)).status_code == 422
    assert (await client.post(path, content=b'{"revision":1,"revision":2}')).status_code == 422
    assert (await client.post(path, content=b"x" * (4 * 1024 * 1024 + 1))).status_code == 413
    assert await counts("regions", "nodes", *MAPPED) == [0] * 6


async def test_large_archive_reopen(client):
    sid = await seed(client)
    data = outline()
    data.update(nodes=[data["nodes"][0]], sources=[])
    for i in range(1, 60):
        data["nodes"].append({"key": f"n{i}", "title": f"观察{i}", "summary": "私有观察", "items": [],
                              "sources": [], "parent": "r" if i <= 9 else f"n{i // 10}"})
    for i in range(580):
        data["sources"].append({"key": f"s{i}", "turn": 1 + i % 26, "role": "user" if i % 2 == 0 else "assistant",
                                "kind": "attachment" if i % 3 else "message", "text": f"私有附件{i}" + "叶" * 1000})
        data["nodes"][1 + i % 59]["sources"].append(f"s{i}")
    encoded = len(json.dumps(data, ensure_ascii=False).encode())
    assert 768 * 1024 < encoded < 4 * 1024 * 1024
    start = perf_counter()
    result = await project(client, sid, data)
    elapsed = perf_counter() - start
    assert await counts(*MAPPED, "links", "messages") == [1, 60, 580, 580, 59, 0]
    async for session in app.dependency_overrides[get_db]():
        await init_db(session.bind)
        await init_db(session.bind)
    start = perf_counter()
    root = (await client.get(url(result))).json()
    child = (await client.get(url(result, root["children"][0]["id"]))).json()
    read = perf_counter() - start
    assert child["sourceCount"] == 580 and child["nodeCount"] == 60
    assert [s["key"] for s in child["sources"]] == [f"s{i}" for i in range(0, 580, 59)]
    assert len(root["children"]) == 9 and len(child["children"]) == 10
    assert await project(client, sid, data) == result
    print(f"ASGI + SQLite, 60 nodes, 580 sources, {encoded} bytes; create {elapsed*1000:.1f} ms, two reads {read*1000:.1f} ms")


async def test_reparent_and_undo_reuse_plain_lift(client):
    sid = await seed(client)
    result = await project(client, sid)
    first, second = (await client.get(url(result))).json()["children"]
    path = "/api/v1/nodes/" + second["id"]
    before = {"parent": result["rootId"], "point": None, "placement": "main"}
    after = {**before, "parent": first["id"]}
    move = {"regionId": result["regionId"], "expectedEntry": result["rootId"], "before": before, "after": after}
    assert (await client.put(path + "/space", json=move)).status_code == 200
    assert (await client.patch(path, json={"title": "水分修订"})).status_code == 200
    assert (await client.get(url(result))).json()["children"] == [first]
    changed = (await client.get(url(result, first["id"]))).json()["children"]
    assert changed == [{**second, "title": "水分修订"}]
    assert (await client.get(url(result, second["id"]))).json()["sources"] == outline()["sources"][::-1]
    assert (await client.put(path + "/space", json=move)).status_code == 409
    assert (await client.put(path + "/space", json={**move, "before": after, "after": before})).status_code == 200
    assert (await client.get(url(result))).json()["children"] == [first, *changed]
    assert await counts("links", "messages", "study_facts", *MAPPED) == [2, 0, 0, 1, 3, 3, 2]


async def test_private_backup_reopens_without_pairing(client, tmp_path):
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
    from app import backup
    from services.research_region import ResearchRegions

    sid = await seed(client)
    result = await project(client, sid)
    connection = await client.post(f"{BASE}/{sid}/connect", json={
        "alias": "local-only", "client": "隔离用例", "permissions": ["read"], "days": 1})
    assert connection.status_code == 200
    original = (await client.get(url(result))).json()
    assert await counts("research_connections") == [1]
    target = tmp_path / "separate.db"
    snapshot = backup.back_up(tmp_path / "api.db", tmp_path / "copy.db")
    backup.restore(target, snapshot)
    engine = create_async_engine(f"sqlite+aiosqlite:///{target}")
    try:
        await init_db(engine)
        async with AsyncSession(engine) as db:
            service = ResearchRegions(ResearchRegionRepository(db))
            assert (await service.read(result["regionId"], result["rootId"])) == original
            assert (await service.read(result["regionId"], original["children"][0]["id"]))["sources"] == outline()["sources"][:1]
            assert await db.scalar(text("SELECT count(*) FROM research_connections")) == 0
    finally:
        await engine.dispose()
    assert await counts("research_connections") == [1]


async def test_detach_branch_then_delete_old_root_never_loses_surviving_material(client):
    sid = await seed(client)
    result = await project(client, sid)
    first, second = [item["id"] for item in (await client.get(url(result))).json()["children"]]
    move = {"regionId": result["regionId"], "expectedEntry": result["rootId"],
            "before": {"parent": result["rootId"], "point": None, "placement": "main"},
            "after": {"parent": None, "point": None, "placement": "main"}}
    assert (await client.put(f"/api/v1/nodes/{first}/space", json=move)).status_code == 200
    assert (await client.delete("/api/v1/nodes/" + result["rootId"])).status_code == 400
    assert await counts(*MAPPED) == [1, 3, 3, 2]
    assert (await client.delete("/api/v1/nodes/" + second)).status_code == 200
    assert (await client.delete("/api/v1/nodes/" + result["rootId"])).status_code == 200
    assert (await client.get(url(result))).json() == {"linked": False}
    remaining = (await client.get(url(result, first))).json()
    assert remaining["rootId"] == first and remaining["sources"] == outline()["sources"][:1]
    assert [row["id"] for row in remaining["items"]] == ["entry1"]
    assert await counts(*MAPPED) == [1, 1, 1, 1]
    assert (await project(client, sid))["rootId"] == first
    assert (await client.delete(f"{REGIONS}/{result['regionId']}")).status_code == 200
    assert await counts(*MAPPED) == [0, 0, 0, 0]


async def test_complete_external_scope_still_cannot_reach_projection(client):
    from app.deps_study import get_research
    from domain.mtl import Invalid
    from services.research_gateway import ResearchGateway

    sid = await seed(client)
    result = await project(client, sid)
    connection = await client.post(f"{BASE}/{sid}/connect", json={
        "alias": "test-a", "client": "离线配对", "permissions": ["append", "read", "source"], "days": 1})
    assert connection.status_code == 200
    async for session in app.dependency_overrides[get_db]():
        gate = ResearchGateway(get_research(session))
        credentials = {"alias": "test-a", "token": "synthetic-for-local-process-only" * 2}
        await gate.call({**credentials, "operation": "connection.pair", "input": {"code": connection.json()["code"]}})
        for operation in ("research.region", "regions.read", "nodes.read", "research.region.create"):
            with pytest.raises(Invalid) as error:
                await gate.call({**credentials, "operation": operation, "input": {"node": result["rootId"]}})
            assert error.value.code == "denied"
        changes = await gate.call({**credentials, "operation": "research.changes"})
        body = json.dumps(changes, ensure_ascii=False)
        assert result["regionId"] not in body and "私有原文" not in body and "私有进展" not in body
        assert changes["items"][0]["id"] == "entry1"


async def test_maximum_shape_and_cleanup(client):
    sid = await seed(client)
    data = outline()
    data["sources"] = [{"key": f"s{i}", "turn": i + 1, "kind": "message", "role": "assistant", "text": "叶片观察"}
                       for i in range(2048)]
    data["nodes"] = [{"key": f"j{i}", "parent": f"j{(i-1)//5}" if i else None, "title": f"观察{i}",
                      "summary": "私有观察", "items": ["entry2"], "sources": [f"s{k}" for k in range(i, 2048, 160)]}
                     for i in range(160)]
    for shape in ("sources", "nodes"):
        extra = {**data[shape][-1], "key": "extra"}
        oversized = {**data, shape: [*data[shape], extra]}
        assert (await client.post(f"{BASE}/{sid}/region", json=oversized)).status_code == 422
    result = await project(client, sid, data)
    assert await counts(*MAPPED, "links") == [1, 160, 2048, 2048, 159]
    assert (await client.delete(f"{REGIONS}/{result['regionId']}")).status_code == 200
    assert await counts(*MAPPED, "research_streams") == [0, 0, 0, 0, 1]
