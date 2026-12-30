"""显式本机增强，未配置或失败时保留原来的词项检索。"""

import asyncio
import threading
from itertools import combinations

import pytest

from app.deps import get_embedding_client, get_llm_client, get_relation_client
from tests.legacy_graph import legacy_graph_client as client
from tests.legacy_graph import legacy
from tests.legacy_graph.deps import get_relation_service
from app.main import app
from domain.ports import LLMError
from infra.db import get_db
from services.discovery_service import DiscoveryService
from services.vector_cache import VectorCache
from tests.http_helpers import ask, new_region, post_and_hang_up
from tests.test_relations_api import everything, find, root, training


class Tiny:
    model = "tiny"
    base_url = "http://127.0.0.1:4040/v1"

    def __init__(self):
        self.seen = []
        self.dimensions = 3

    async def embed(self, texts):
        self.seen.append(texts)
        result = []
        for text in texts:
            if "震荡" in text:
                vector = [1, 0, 0]
            elif "耳机" in text:
                vector = [0, 1, 0]
            else:
                vector = [0, 0, 1]
            result.append(vector[:self.dimensions])
        return result


async def test_explicit_local_only_does_not_change_the_existing_preview_or_database(client):
    region, rate, batch, _ = await training(client)
    area = region["id"]
    tiny = Tiny()
    originals = {
        key: (await client.get(f"/api/v1/nodes/{key}/messages")).json() for key in (rate, batch)
    }
    app.dependency_overrides[get_embedding_client] = lambda: tiny
    app.dependency_overrides[get_llm_client] = lambda: pytest.fail("不应使用聊天模型")
    app.dependency_overrides[get_relation_client] = lambda: pytest.fail("不应请求判断")
    before = await everything()
    local = await find(client, area, focusId=rate)
    assert len(local["items"]) == 1 and tiny.seen == []
    preview = await find(client, area, focusId=rate, mode="semantic", scoreVersion="dimensions-v1")
    assert preview["revision"] == local["revision"] and preview.get("note") is None
    assert preview["items"] and len(tiny.seen) == 1
    item = preview["items"][0]
    assert (item["fromId"], item["toId"], item["kind"]) == (rate, batch, "candidate")
    assert item["scoreVersion"] == "dimensions-v1"
    assert item["s"] > 0 and item["sTopic"] > 0 and item["coverageWeight"] == .75
    assert item["dimensions"]["M"] is None and item["missing"]["M"]
    assert set(item["dimensions"]) == set("TCMQK")
    assert {"terms", "T", "K", "Q"} <= set(item["channels"])
    for source in [item["evidence"], *item["sources"].values()]:
        for side, key in (("from", rate), ("to", batch)):
            assert source[side]
            for evidence in source[side]:
                assert evidence["nodeId"] == key
                body = next(m["content"] for m in originals[key] if m["id"] == evidence["messageId"])
                assert body[evidence["start"]:evidence["end"]] in evidence["quote"] and evidence["quote"] in body
    inverse = await find(client, area, focusId=batch, mode="semantic", template="topic")
    assert next(i for i in inverse["items"] if i["toId"] == rate)["sTopic"] == item["sTopic"]
    assert len(tiny.seen) == 1 and await everything() == before


async def test_missing_or_broken_local_model_returns_the_same_terms_and_notice(client):
    region, rate, *_ = await training(client)
    expected = await find(client, region["id"], focusId=rate)
    result = await find(client, region["id"], focusId=rate, mode="semantic")
    assert result["note"] and result["items"] == expected["items"]

    class Broken(Tiny):
        async def embed(self, texts):
            raise LLMError("offline", "本机向量暂时不可用")

    app.dependency_overrides[get_embedding_client] = Broken
    result = await find(client, region["id"], focusId=rate, mode="semantic", template="analogy")
    assert "暂时不可用" in result["note"] and result["items"] == expected["items"]


async def test_virtual_empty_offline_answers_markdown_quotes_and_other_regions_never_become_embedding_material(client):
    region = await new_region(client, "梯度下降")
    root_id = region["rootNodeId"]
    await ask(client, root_id, "> 文档原话不可用作问题\n你好，请问步长震荡如何处理？")
    draft = (await client.post(f"/api/v1/regions/{region['id']}/abstract")).json()
    await client.post(f"/api/v1/regions/{region['id']}/abstract/apply", json={"draftId": draft["draftId"]})
    await root(client, region, "不参与分析的空标题")
    await root(client, region, "梯度变化", "步长震荡反复出现")
    outside = await new_region(client, "无关区域")
    await ask(client, outside["rootNodeId"], "别处不可见的材料")
    tiny = Tiny()
    app.dependency_overrides[get_embedding_client] = lambda: tiny
    result = await find(client, region["id"], mode="semantic")
    assert result["coverage"]["eligible"] == result["coverage"]["unconfirmed"] == 2
    sent = repr(tiny.seen)
    assert "步长震荡" in sent
    for forbidden in ("无需", "离线回答", "请问", "不可见", "牛顿法", "空标题", "文档原话"):
        assert forbidden not in sent


async def test_malformed_options_are_rejected_before_embedding(client):
    region, *_ = await training(client)
    tiny = Tiny()
    app.dependency_overrides[get_embedding_client] = lambda: tiny
    for body in ({"template": "other"}, {"mode": "semantic", "scoreVersion": "terms-v1"},
                 {"mode": "semantic", "focusId": "unknown"}, {"mode": "semantic", "fromMessageId": "bad"}):
        await find(client, region["id"], status=404 if body.get("focusId") else 422, **body)
    assert tiny.seen == []


async def test_disconnecting_during_a_batch_interrupts_the_local_model(client):
    region, *_ = await training(client)
    began, done = asyncio.Event(), asyncio.Event()

    class Slow(Tiny):
        async def embed(self, texts):
            began.set()
            try:
                await asyncio.Event().wait()
            finally:
                done.set()

    app.dependency_overrides[get_embedding_client] = Slow
    await post_and_hang_up(f"/api/v1/regions/{region['id']}/relations/preview", {"mode": "semantic"}, began, application=legacy)
    assert done.is_set()


async def test_group_and_tree_analysis_get_an_upper_triangle_even_without_a_model(client):
    region, rate, batch, podcast = await training(client)
    empty = await root(client, region, "无内容")
    async for db in app.dependency_overrides[get_db]():
        base = await get_relation_service(db)
        keys = [rate, batch, podcast, empty]
        local = await DiscoveryService(base, None, 1).analyze(region["id"], keys)
        assert set(local) == set(combinations(sorted(keys), 2))
        assert all(s.s is None and s.s_topic is None and s.x is None for s in local.values())
        matrix = await DiscoveryService(base, Tiny(), 1).analyze(region["id"], keys)
        assert matrix[tuple(sorted((rate, batch)))].s_topic > matrix[tuple(sorted((podcast, batch)))].s_topic
        assert all(s.s_topic is None for pair, s in matrix.items() if empty in pair)
        with pytest.raises(ValueError):
            await DiscoveryService(base, Tiny(), 1).analyze(region["id"], [rate, "不在本区"])


async def test_cache_keys_separate_profiles_model_dimensions_versions_regions_and_source_text():
    now = [0]
    cache, tiny, stop = VectorCache(clock=lambda: now[0]), Tiny(), threading.Event()

    async def run(texts, region="a", version=1):
        return await cache.get(region, tiny, version, texts, stop)

    first = await run(["震荡", "震荡"])
    assert list(first) == ["震荡"] and tiny.seen == [["震荡"]]
    await run(["震荡", "耳机"])
    await run(["耳机", "震荡"])
    assert tiny.seen == [["震荡"], ["耳机"]]
    await run(["震荡"], region="b")
    await run(["震荡"], version=2)
    tiny.model = "tiny-2"
    await run(["震荡"])
    tiny.base_url += "/c"
    await run(["震荡"])
    assert len(tiny.seen) == 6
    tiny.dimensions = 2
    with pytest.raises(LLMError, match="维度"):
        await run(["震荡", "新震荡"])
    changed = await run(["震荡", "新震荡"])
    assert len(changed["震荡"]) == 2
    now[0] += 901
    await run(["震荡"])
    assert len(tiny.seen) == 9 and cache.used == 2
    cache.discard("a")
    assert cache.used == 0 and not cache.active


async def test_cache_rejects_large_inputs_discards_late_results_and_never_stores_plaintext():
    cache, tiny, stop = VectorCache(limit=5), Tiny(), threading.Event()
    with pytest.raises(LLMError, match="预算"):
        await cache.get("a", tiny, 0, ["长句" * 20], stop, 10)
    assert not tiny.seen
    await cache.get("a", tiny, 0, [f"第一条消息{i}" for i in range(34)], stop)
    assert len(cache.cache) == 1 and "第一条消息" not in repr(cache.cache)
    assert list(map(len, tiny.seen)) == [16, 16, 2]

    class DeleteDuringRequest(Tiny):
        async def embed(self, texts):
            cache.discard("a")
            return await super().embed(texts)

    with pytest.raises(LLMError, match="已停止"):
        await cache.get("a", DeleteDuringRequest(), 0, ["正在删除的内容"], stop)
    assert not cache.cache and not cache.active
