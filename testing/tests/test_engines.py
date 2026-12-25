"""测试引擎：互不相干，连不出去，开关只认口令，故障说停就停。"""

import httpx
import pytest

from testing.oracles.observe import read
from testing.runner.sandbox import PYTHON, ROOT, Engine


def api(engine: Engine) -> httpx.Client:
    return httpx.Client(base_url=f"{engine.base}/api/v1", trust_env=False, timeout=10)


def test_two_engines_share_nothing(engines):
    one, two = engines(), engines()
    about = [engine.control("GET", "hello") for engine in (one, two)]
    for part in ("pid", "database", "settings", "instance", "run"):
        assert about[0][part] != about[1][part], part
    assert one.port != two.port
    assert api(one).post("/regions", json={"name": "只在第一个里"}).status_code == 200
    assert len(read(one.sandbox.database)["regions"]) == 1 and read(two.sandbox.database)["regions"] == []


def test_it_cannot_reach_the_internet_even_when_told_to(engines):
    engine = engines()
    body = {"provider": "openai", "model": "m", "base_url": "https://api.deepseek.com", "api_key": "not-a-real-key"}
    answer = api(engine).post("/settings/model/test", json=body).json()
    seen = engine.control("GET", "seen")
    assert not answer["ok"] and seen["blocked"] == ["api.deepseek.com"]
    assert [(call["task"], call["status"], call["physical"]) for call in seen["calls"]] == [("connection", "failed", 1)]


def test_the_switches_need_the_password_and_the_real_app_has_none(engines):
    engine = engines()
    assert httpx.get(f"{engine.base}/__test__/hello", trust_env=False).status_code == 403
    assert httpx.post(f"{engine.base}/__test__/fault", json={}, headers={"x-test-token": "猜一个".encode().hex()}, trust_env=False).status_code == 403
    with pytest.raises(httpx.HTTPStatusError):
        engine.control("POST", "fault", {"point": "model.start", "action": "rm -rf"})
    packaged = (ROOT / "scripts" / "package_common.py").read_text(encoding="utf-8")
    assert "testing" not in packaged  # 打包时不带上它


def test_a_fault_happens_once_and_exactly_there(engines):
    engine = engines()
    client = api(engine)
    root = client.post("/regions", json={"name": "故障"}).json()["rootNodeId"]
    engine.control("POST", "fault", {"point": "model.chunk", "action": "error", "after": 2, "task": "chat"})
    first = client.post(f"/nodes/{root}/messages?stream=v2", json={"content": "一二三四五六七八"}).text
    assert "event: error" in first and "event: done" not in first
    said = client.get(f"/nodes/{root}/messages").json()
    assert [item["status"] for item in said] == ["completed", "interrupted"] and said[1]["content"]
    assert "event: done" in client.post(f"/nodes/{root}/messages?stream=v2", json={"content": "再问"}).text
    assert engine.control("GET", "faults")["left"] == []


def test_a_crash_after_saving_leaves_no_lock_behind(engines):
    """已经写进去、还没来得及说“好了”就退出：重开之后内容在，节点能用。"""
    engine = engines()
    client = api(engine)
    root = client.post("/regions", json={"name": "崩溃"}).json()["rootNodeId"]
    engine.control("POST", "fault", {"point": "model.chunk", "action": "crash", "after": 1, "task": "chat"})
    with pytest.raises(httpx.HTTPError):
        client.post(f"/nodes/{root}/messages?stream=v2", json={"content": "说到一半就没了"})
    assert len(read(engine.sandbox.database)["generations"]) == 1
    engine.start()
    tables = read(engine.sandbox.database)
    assert tables["generations"] == [] and [row["status"] for row in tables["messages"]] == ["completed", "interrupted"]
    assert "event: done" in api(engine).post(f"/nodes/{root}/messages?stream=v2", json={"content": "接着问"}).text


def test_the_engine_goes_away_with_its_parent(tmp_path):
    """测试程序被强行结束，引擎不能留在后台。"""
    import subprocess
    import time

    script = (
        "import sys; sys.path[:0] = [%r, %r]\n"
        "from pathlib import Path; from testing.runner.sandbox import Engine, Sandbox\n"
        "e = Engine(Sandbox.create(Path(%r), 'gone', 'a1')); e.start(); print(e.base, flush=True); import time; time.sleep(60)"
    ) % (str(ROOT), str(ROOT / "backend"), str(tmp_path / "runs"))
    parent = subprocess.Popen([str(PYTHON), "-c", script], stdout=subprocess.PIPE, text=True)
    assert parent.stdout
    base = parent.stdout.readline().strip()
    assert httpx.get(f"{base}/health", trust_env=False).status_code == 200
    parent.kill()
    parent.wait()
    for _ in range(40):
        try:
            httpx.get(f"{base}/health", trust_env=False, timeout=1)
        except httpx.HTTPError:
            return
        time.sleep(0.1)
    raise AssertionError("引擎还在后台跑")
