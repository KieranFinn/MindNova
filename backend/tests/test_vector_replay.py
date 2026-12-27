"""H06：换掉向量模型后，重看采用过的父表、分数与模板，不再调用模型。"""

import asyncio
import json
from contextlib import contextmanager

import pytest

from app.main import app
from domain.history import positions_data
from domain.topic_forest import Circle, study_order
from domain.view_history import replay_view
from infra.db import get_db
from infra.repositories.history import HistoryRepository
from services import graph_views
from services.discovery_service import DiscoveryService
from services.drafts import discard_region
from services.vector_cache import VectorCache, embeddings
from tests.http_helpers import ask, new_region
from tests.merge_helpers import forbid
from tests.test_graph_views import change, path
from tests.test_history import steps_of
from tests.test_model_profiles import put, route
from tests.test_relations_api import everything, root
from tests.test_semantic_api import endpoint, save


class LocalVectors:
    """真 HTTP 回环接口。模型 A、B 对同一组原句选出不同父主题，维数也不同。"""

    def __init__(self):
        self.calls = []
        self.revised = False

    async def __aenter__(self):
        self.server = await asyncio.start_server(self.handle, "127.0.0.1", 0)
        self.url = f"http://127.0.0.1:{self.server.sockets[0].getsockname()[1]}/v1"
        return self

    async def __aexit__(self, *_):
        self.server.close()
        await self.server.wait_closed()

    def vector(self, model, text):
        if model == "vector-a":
            return [0, 1] if "beta" in text else [1, 0]
        if "alpha" in text:
            return [1, 0, 0]
        if "beta" in text:
            return [0, 1, 0]
        return [4, 0, 3] if self.revised else [0, 4, 3]

    async def handle(self, reader, writer):
        try:
            head = (await reader.readuntil(b"\r\n\r\n")).decode("ascii").split("\r\n")
            headers = {k.lower(): v for k, v in (line.split(": ", 1) for line in head[1:] if ": " in line)}
            body = json.loads(await reader.readexactly(int(headers["content-length"])))
            self.calls.append((head[0], "authorization" in headers, body))
            data = [
                {"index": index, "embedding": self.vector(body["model"], text)}
                for index, text in reversed(list(enumerate(body["input"])))
            ]
            payload = json.dumps({"data": data}).encode()
            writer.write(
                f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(payload)}\r\n"
                "Connection: close\r\n\r\n".encode() + payload
            )
            await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()


async def configure(client, local, version=0, model="vector-a", budget=3400):
    result = await put(client, "local", version=version, name="本机向量", model=model, baseUrl=local.url,
                       capabilities=["embedding"], apiKey=None, inputBudget=budget)
    assert result.status_code == 200, result.text
    if version == 0:
        result = await route(client, 1, embedding="local")
        assert result.status_code == 200, result.text
    assert result.json()["tasks"] == {"embedding": "local"}
    return result.json()["version"]


async def corpus(client):
    area = await new_region(client, "大气反馈")
    a = area["rootNodeId"]
    await ask(client, a, "alpha 大气反馈会改变气候系统的响应")
    b = await root(client, area, "辐射效应", "beta 辐射效应改变地表能量平衡")
    child = await root(client, area, "水汽温室反馈", "gamma 水汽温室反馈放大原有变化")
    left = await save(client, area, a, child, reason="水汽温室反馈属于大气反馈")
    right = await save(client, area, b, child, reason="水汽的温室作用属于辐射效应")
    return area, a, b, child, left["id"], right["id"]


async def preview(client, area, vectors=True):
    result = await client.post(path(area) + "/preview", json={"useVectors": vectors})
    assert result.status_code == 200, result.text
    data = result.json()
    assert not data["note"] and not data["conflicts"]
    assert len(data["primaryEdges"]) == len(data["secondaryEdges"]) == 1
    for edge in data["primaryEdges"] + data["secondaryEdges"]:
        assert edge["direct"]
        if vectors:
            assert edge["similarity"] is not None
            assert edge["score"] == pytest.approx(.80 + .20 * edge["similarity"], abs=1e-12)
        else:
            assert edge["similarity"] is None and edge["score"] == 1
    return data


async def apply(client, area, draft):
    response = await client.post(path(area) + "/apply", json=change(draft["version"], draftId=draft["draftId"]))
    assert response.status_code == 200, response.text
    adopted = response.json()
    assert adopted["primary"] == draft["primaryEdges"] and adopted["roots"] == draft["roots"]
    assert adopted["version"] == draft["version"] + 1
    return adopted


async def frames(client, area):
    """真实时间线和新会话从数据库取出的步骤逐一核对，再从空视图重建每一帧。"""
    timeline = await steps_of(client, area["id"])
    assert not any(item["inferred"] for item in timeline)
    async for db in app.dependency_overrides[get_db]():
        stored = await HistoryRepository(db).list_by_region(area["id"])
    views, snapshots = {}, []
    for step, item in zip(stored, timeline, strict=True):
        assert (step.seq, step.kind, step.data) == (item["seq"], item["kind"], item["data"])
        replay_view(views, step)
        if step.kind == "view_tree":
            snapshots.append({key: view.outline() | positions_data(view.positions) for key, view in views.items()})
    return snapshots


@contextmanager
def no_recalculation(monkeypatch):
    def forbidden(*_args, **_kwargs):
        pytest.fail("采用、回放或切换模板时不应重新分析向量、算分或选父")

    with monkeypatch.context() as patch:
        patch.setattr(DiscoveryService, "analyze", forbidden)
        patch.setattr(VectorCache, "get", forbidden)
        patch.setattr(graph_views, "classify", forbidden)
        patch.setattr(graph_views, "choose_parents", forbidden)
        yield


async def test_h06_vectors_choose_different_parents_but_replay_keeps_the_original_scores(client, monkeypatch):
    area, a, b, child, first_id, second_id = await corpus(client)
    warm = await root(client, area, "升温", "升温使空气含水量增加")
    wet = await root(client, area, "湿度增加", "湿度上升增强温室效应")
    await save(client, area, b, child, "prerequisite", reason="先理解辐射作用再讨论水汽反馈")
    for source, target, mechanism in ((warm, wet, "蒸发增强"), (wet, warm, "吸收长波辐射")):
        await save(client, area, source, target, "causal", fromCondition="水分充足", mechanism=mechanism)
    forbid("选择主父、切换模板与查看历史都不能使用聊天模型")
    original = await everything()
    async with LocalVectors() as local:
        version = await configure(client, local)
        await preview(client, area, vectors=False)
        assert local.calls == []
        first = await preview(client, area)
        assert first["primaryEdges"][0]["id"] == first_id and first["primaryEdges"][0]["parent"] == a
        assert first["secondaryEdges"][0]["id"] == second_id
        assert (await preview(client, area))["primaryEdges"] == first["primaryEdges"]
        assert len(local.calls) == 1 and await everything() == original
        with no_recalculation(monkeypatch):
            saved = await apply(client, area, first)
            assert await frames(client, area) == [{"hierarchy": saved}]
            assert await configure(client, local, version, "vector-b") == version + 1
            assert (await client.get(path(area))).json() == saved
            assert await frames(client, area) == [{"hierarchy": saved}]

            network = path(area, "network")
            history = [{"hierarchy": saved}]
            for index, template in enumerate(("study", "cause")):
                result = await client.put(network, json=change(index, template=template))
                assert result.status_code == 200, result.text
                assert result.json()["template"] == template and result.json()["version"] == index + 1
                assert (await client.get(network)).json() == result.json()
                assert (await client.get(path(area))).json() == saved
                history.append({"hierarchy": saved, "network": result.json()})
                assert await frames(client, area) == history
            assert len(local.calls) == 1
            # 两条因果反馈边都还在。前置排序只有一条依赖，不能把这个环算进去。
            edges = (await client.get(endpoint(area))).json()

            def arrows(kind):
                return [(e["fromId"], e["toId"]) for e in edges if e["kind"] == kind and e["status"] == "active"]

            assert arrows("prerequisite") == [(b, child)]
            assert set(arrows("causal")) == {(warm, wet), (wet, warm)}
            order = study_order([a, b, child, warm, wet], arrows("prerequisite"))
            assert order.index(b) < order.index(child)
            with pytest.raises(Circle):
                study_order([warm, wet], arrows("causal"))

        # 只有明确再次预览时才调用替换后的本机模型。新预览并不自动覆盖旧父表。
        second = await preview(client, area)
        assert second["primaryEdges"][0]["id"] == second_id and second["primaryEdges"][0]["parent"] == b
        assert second["secondaryEdges"][0]["id"] == first_id
        assert first["primaryEdges"][0]["score"] != second["primaryEdges"][0]["score"]
        assert (await client.get(path(area))).json() == saved
        assert [body["model"] for _, _, body in local.calls] == ["vector-a", "vector-b"]
        for request, has_key, body in local.calls:
            assert request.startswith("POST /v1/embeddings ") and not has_key
            assert set(body) == {"model", "input"}
            assert "升温" not in str(body) and "湿度" not in str(body)
        assert local.calls[0][2]["input"] == local.calls[1][2]["input"]
        with no_recalculation(monkeypatch):
            changed = await apply(client, area, second)
            # 丢掉内存草稿和向量。当前主父已经改成 B，重放第 1 帧仍必须得到 A 及其原分数。
            discard_region(area["id"])
            embeddings.discard(area["id"])
            assert await frames(client, area) == [*history, {"hierarchy": changed, "network": history[-1]["network"]}]
            assert (await client.get(path(area))).json() == changed
            assert len(local.calls) == 2
            for model, parent, adopted in (("A", "大气反馈", saved), ("B", "辐射效应", changed)):
                edge, = adopted["primary"]
                print(f"模型 {model} · 主父「{parent}」 · S={edge['similarity']:.6f} · H={edge['score']:.6f}")
            print("两种模型首次预览各取一次本机向量。重复预览、采用、切换模板和历史重建均无额外调用。")
    after = await everything()
    for table in ("messages", "nodes", "node_layouts", "links", "semantic_relations", "relation_evidence"):
        assert after[table] == original[table]


async def test_h06_cache_uses_configuration_version_even_at_identical_url_model_and_dimension(client):
    area, _, _, _, left, right = await corpus(client)
    async with LocalVectors() as local:
        version = await configure(client, local, model="vector-b")
        before = await preview(client, area)
        assert before["primaryEdges"][0]["id"] == right
        local.revised = True
        assert (await preview(client, area))["primaryEdges"] == before["primaryEdges"]
        assert len(local.calls) == 1
        assert await configure(client, local, version, model="vector-b", budget=4096) == version + 1
        assert len(local.calls) == 1
        after = await preview(client, area)
        assert after["primaryEdges"][0]["id"] == left
        assert (await preview(client, area))["primaryEdges"] == after["primaryEdges"]
        assert len(local.calls) == 2 and local.calls[0] == local.calls[1]
        assert (await client.get(path(area))).json()["primary"] == []
        assert await frames(client, area) == []
        assert (await client.delete(f"/api/v1/regions/{area['id']}")).is_success
        assert not any(space[0] == area["id"] for space, _, _ in embeddings.cache)
        print("相同本机地址、型号、维数与材料，四次预览，版本修改前后各取一次向量。删除区域已清缓存。")
