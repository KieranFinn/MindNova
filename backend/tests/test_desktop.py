"""应用里的引擎：不占端口、跟着窗口退出、能用上终端里设好的密钥。"""

import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pytest

from app.config import ROOT_DIR
from app.desktop import ask_shell, read_answer

BACKEND = ROOT_DIR / "backend"


@pytest.fixture
def fake_shell(tmp_path, monkeypatch):
    """换掉用户的 shell，测试绝不去读真正的密钥。"""

    def install(startup: str) -> None:
        script = tmp_path / "shell"
        script.write_text(f'#!/bin/sh\n{startup}\nexec /bin/sh -c "$2"\n', encoding="utf-8")
        script.chmod(0o755)
        monkeypatch.setenv("SHELL", str(script))

    return install


NAMES = ["DEEPSEEK_API_KEY", "OPENAI_API_KEY"]


def test_keys_set_in_the_terminal_reach_the_app(fake_shell):
    fake_shell("export DEEPSEEK_API_KEY='from shell'; echo 欢迎回来")
    assert read_answer(ask_shell(NAMES), NAMES) == {"DEEPSEEK_API_KEY": "from shell"}


@pytest.mark.parametrize("startup", ["exit 1", "sleep 30", "exec /usr/bin/true"])
def test_a_broken_shell_never_blocks_the_app(fake_shell, startup):
    fake_shell(startup)
    started = time.monotonic()
    assert read_answer(ask_shell(NAMES), NAMES, timeout=0.3) == {}
    assert time.monotonic() - started < 2


def test_nothing_is_asked_when_there_is_no_need(monkeypatch):
    monkeypatch.setenv("SHELL", "/does/not/exist")
    assert ask_shell([]) is None and ask_shell(NAMES) is None
    assert read_answer(None, NAMES) == {}


@pytest.fixture
def engine(tmp_path):
    folder = Path(tempfile.mkdtemp(prefix="dmq-", dir="/tmp"))  # 套接字路径有长度上限，用短一点的
    path = folder / "engine.sock"
    process = subprocess.Popen(
        [sys.executable, "-m", "app.desktop", str(path)], cwd=BACKEND,
        env={**os.environ, "SHELL": "", "DATABASE_URL": f"sqlite+aiosqlite:///{tmp_path / 'app.db'}", "ALLOWED_HOSTS": '["localhost"]'},
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    )
    assert process.stdout.readline() == "ready\n"
    yield process, path
    process.kill()
    process.communicate()
    if path.exists():
        path.unlink()
    folder.rmdir()


def get(path: Path, target: str) -> str:
    with socket.socket(socket.AF_UNIX) as connection:
        connection.connect(str(path))
        connection.sendall(f"GET {target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n".encode())
        return b"".join(iter(lambda: connection.recv(65536), b"")).decode()


def test_engine_answers_without_opening_a_port(engine):
    process, path = engine
    assert '"regions":[]' in get(path, "/api/v1/regions")
    ports = subprocess.run(
        ["lsof", "-nP", "-a", "-p", str(process.pid), "-iTCP"], capture_output=True, text=True
    ).stdout
    assert ports == "", "应用里的引擎不能占用端口"


@pytest.mark.parametrize("how", ["窗口关闭", "收到退出信号"])
def test_engine_leaves_with_the_window(engine, how):
    process, path = engine
    if how == "窗口关闭":
        process.stdin.close()
    else:
        process.send_signal(signal.SIGTERM)
    process.wait(timeout=5)
    assert not path.exists()
