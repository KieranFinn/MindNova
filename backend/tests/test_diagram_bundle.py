"""只使用合成的配置和应用临时目录。无需下载或模型服务。"""
import json
from pathlib import Path
from unittest.mock import patch

import pytest

from app.main import app
from domain.figure_specs import parse_body
from domain.machine import execute
from infra.graphics_library import GraphicsLibrary
from tests.figure_build import built, compiled
from tests.http_helpers import new_region
from tests.test_figure_storage import CASE, SCENE, counts, illustrate, source
from tests.test_mgl_machine import example, finish

DEPOT = Path(__file__).resolve().parents[2] / "graphics"
BASE = "/api/v1/settings/graphic-packs"


async def test_all_parts_compile_without_persistent_dependencies(tmp_path):
    library = GraphicsLibrary(tmp_path / "installed", DEPOT)
    assert not library.snapshot()
    for key in library.catalog:
        await library.change(key, True)
    saved = library.snapshot()
    assert len(saved) == sum(row["count"] for row in library.catalog.values())
    for key in library.catalog:
        await library.change(key, False)
    assert not library.snapshot()
    for key, part in saved.items():
        item = dict(id="marker", name="移动标记", part=key, size=[1,2,3], pos=["speed*t", 0, 0])
        if part.get("adjustable"):
            item["pieces"] = 10
        plan = {**SCENE, "objects":[SCENE["objects"][0],item], "review":"核对了时刻、速度与位移", "mel":CASE}
        told, fixes = built(plan, saved)
        spec = told.spec
        assert told.state == "complete" and not fixes
        assert all("part" not in o for o in spec["objects"])
        assert parse_body(json.dumps(spec)) == spec
        # 没装这个部件时只少这一件，剩下的照样画。
        told, fixes = built(plan)
        assert len(told.spec["objects"]) == 1 and fixes["去掉部件"] == 1


async def test_pack_api_integrity_and_removal(client, tmp_path):
    depot = tmp_path / "depot"
    depot.mkdir()
    dest = tmp_path / "installed"
    api = GraphicsLibrary(dest, depot)
    with patch.object(app.state, "graphics", api, create=True):
        assert (await client.get(BASE)).json()["items"][0]["status"] == "available"
        assert (await client.post(BASE+"/unknown")).status_code == 404
        name = "geometry.mglpack"
        (depot/name).write_bytes(b'{"format":1}')
        assert (await client.post(BASE+"/geometry")).status_code == 422
        assert not dest.exists()
        (depot/name).write_bytes((DEPOT/name).read_bytes())
        assert (await client.post(BASE+"/geometry")).json()["items"][0]["status"] == "installed"
        assert "coil" in api.snapshot()
        (dest/name).write_bytes(b"corrupt")
        assert not api.snapshot()
        assert (await client.get(BASE)).json()["items"][0]["status"] == "invalid"
        assert (await client.post(BASE+"/geometry")).json()["items"][0]["status"] == "installed"
        assert (await client.delete(BASE+"/geometry")).json()["items"][0]["status"] == "available"
        assert not api.snapshot()


@pytest.mark.parametrize("damage", [True, False])
async def test_combined_call_never_pays_a_second_time(client, tmp_path, damage):
    region = await new_region(client)
    node = region["rootNodeId"]
    body = await source(client,node,region["id"])
    calls = []
    library = GraphicsLibrary(tmp_path, DEPOT)
    await library.change("mechanics", True)
    data = example(True)
    data["mel"] = finish(data)["narration"]
    data["objects"][0].update(part="gear")
    del data["objects"][0]["type"]
    if damage:
        del data["mel"]["rules"]["end"]

    class Synthetic:
        async def chat_stream(self, messages, json_output=False):
            calls.append(json.loads(messages[-1]["content"]))
            yield json.dumps(data)

    with patch.object(app.state, "graphics", library, create=True):
        reply = await illustrate(client, node, body, Synthetic())
    assert len(calls) == 1 and "gear" in calls[0]["parts"] and "cell" not in calls[0]["parts"]
    assert reply.status_code == 200, reply.text
    assert await counts() == [1,1,0]
    walk = reply.json()["spec"]["walk"]
    # 漏讲一条规则时照常播放，只记下少了一步。
    assert len(walk["steps"]) == 3 and walk["skipped"] == int(damage)


def test_initial_path_is_not_enough():
    data = example()
    story = finish(data)["narration"]
    # 初值能结束。若只有当前分支有终点，另一侧会越界，必须在保存前发现。
    data["logic"]["rules"][0]["when"] = "idx>=length+1"
    told, fixes = built({**data,"mel":story})
    assert fixes["收窄滑杆"] or fixes["补停止条件"]
    for value in (told.spec["controls"][0]["min"], told.spec["controls"][0]["max"]):
        assert execute(told.spec["logic"], {"limit": value})


async def test_remote_transfer_is_pinned_and_bounded(tmp_path):
    from contextlib import asynccontextmanager

    received = []
    class Response:
        status_code = 200
        headers = {}
        async def aiter_raw(self, chunk_size):
            yield (DEPOT / "math.mglpack").read_bytes()

    @asynccontextmanager
    async def stream(method, url, headers):
        received.append((method,url,headers))
        yield Response()

    library = GraphicsLibrary(tmp_path/"store", DEPOT, "https://packs.invalid/v1")
    with patch("infra.graphics_library.AsyncClient") as factory:
        factory.return_value.__aenter__.return_value.stream = stream
        await library.change("math", True)
        await library.change("math", True)
        assert "axes" in library.snapshot()
        with pytest.raises(ValueError):
            await library.change("biology", True)
        assert "cell" not in library.snapshot()
        assert not factory.call_args.kwargs["follow_redirects"]
        assert received == [("GET","https://packs.invalid/v1/"+name+".mglpack",{"Accept-Encoding":"identity"})
                            for name in ("math","biology")]
