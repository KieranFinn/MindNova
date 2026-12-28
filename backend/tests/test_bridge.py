"""Windows 和安卓用的入口：不走网络，也能逐段推送、中途停下、备份恢复。"""

import json
import os
import subprocess
import sys

import pytest

from app.config import ROOT_DIR


class Shell:
    """扮演外壳：一行一条地说话。"""

    def __init__(self, tmp_path, **env):
        self.process = subprocess.Popen(
            [sys.executable, "-m", "app.bridge"], cwd=ROOT_DIR / "backend",
            env={**os.environ, "DATABASE_URL": f"sqlite+aiosqlite:///{(tmp_path / 'app.db').as_posix()}",
                 "ALLOWED_HOSTS": '["localhost"]', "FAKE_CHUNK_DELAY": "0.01", **env},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        self.key = 0
        assert self.read() == {"ready": True}

    def read(self) -> dict:
        return json.loads(self.process.stdout.readline())

    def say(self, **message) -> int:
        self.key += 1
        self.process.stdin.write(json.dumps({"id": self.key, **message}).encode() + b"\n")
        self.process.stdin.flush()
        return self.key

    def until_end(self) -> list[dict]:
        events = [self.read()]
        while not {"end", "error"} & events[-1].keys():
            events.append(self.read())
        return events

    def ask(self, method, path, body=None):
        headers = {"Content-Type": "application/json"} if body else {}
        self.say(method=method, path=f"/api/v1{path}", headers=headers, body=json.dumps(body) if body else None)
        events = self.until_end()
        return events[0].get("status"), json.loads("".join(event.get("text", "") for event in events))


@pytest.fixture
def shell(tmp_path):
    shell = Shell(tmp_path)
    yield shell
    shell.process.kill()
    shell.process.communicate()


def test_requests_stream_and_stop_without_a_network(shell):
    status, region = shell.ask("POST", "/regions", {"name": "中文 区域"})
    assert (status, region["name"]) == (200, "中文 区域")
    node = region["rootNodeId"]
    body = json.dumps({"content": "问题" * 200, "request_id": "r"})
    message = {"method": "POST", "path": f"/api/v1/nodes/{node}/messages?stream=v2", "body": body,
               "headers": {"Content-Type": "application/json"}}
    key = shell.say(**message)
    seen = [shell.read() for _ in range(4)]
    assert seen[0]["status"] == 200 and "event: delta" in seen[1]["text"]
    shell.key -= 1
    shell.say(cancel=True)
    assert shell.until_end()[-1] == {"id": key, "end": True}
    answer = shell.ask("GET", f"/nodes/{node}/messages")[1][-1]
    assert answer["status"] == "interrupted" and answer["content"].startswith("离线回答")
    assert shell.ask("GET", "/regions/missing")[0] == 404


def test_backup_and_restore_through_the_bridge(shell, tmp_path):
    shell.ask("POST", "/regions", {"name": "备份前"})
    saved = tmp_path / "备份.db"
    shell.say(task="backup", path=str(saved))
    assert "end" in shell.until_end()[-1] and saved.exists()
    shell.ask("POST", "/regions", {"name": "备份后"})
    wrong = tmp_path / "wrong.db"
    wrong.write_bytes(b"nothing" * 100)
    shell.say(task="restore", path=str(wrong))
    assert "损坏" in shell.until_end()[-1]["error"]
    assert len(shell.ask("GET", "/regions")[1]["regions"]) == 2
    shell.say(task="unknown", path=str(saved))
    assert "不支持" in shell.until_end()[-1]["error"]
    assert len(shell.ask("GET", "/regions")[1]["regions"]) == 2
    shell.say(task="restore", path=str(saved))
    assert "end" in shell.until_end()[-1]
    assert [item["name"] for item in shell.ask("GET", "/regions")[1]["regions"]] == ["备份前"]


def test_engine_leaves_quietly_when_the_window_is_gone(shell):
    region = shell.ask("POST", "/regions", {"name": "x"})[1]
    path = f"/api/v1/nodes/{region['rootNodeId']}/messages?stream=v2"
    shell.say(method="POST", path=path, headers={"Content-Type": "application/json"}, body='{"content": "问"}')
    shell.until_end()
    shell.process.stdin.close()
    assert shell.process.wait(timeout=8) == 0
    assert shell.process.stderr.read() == b""


def test_engine_reports_startup_failure_without_details(monkeypatch, capsys):
    from app.bridge import Bridge, Engine

    async def fail(self, lines):
        raise OSError("details of a private path")

    monkeypatch.setattr(Bridge, "serve", fail)
    messages = []
    engine = Engine(lambda line: messages.append(json.loads(line)))
    engine.start()
    engine.stop()
    assert messages == [{"ready": False}]
    assert capsys.readouterr().err == "engine failed: OSError\n"
