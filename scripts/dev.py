#!/usr/bin/env python3
"""在浏览器里调试：改了代码，网页马上跟着变，不用重新做应用。

    python3 scripts/dev.py          # 用一份练手的数据，和真正的对话分开
    python3 scripts/dev.py --mine   # 把真正的对话复制一份来看，原来的不会动

按 Ctrl+C 停止。始终是离线演示，不花钱；想试真正的模型，在网页的设置里接入，和应用的设置分开存。
"""

import argparse
import os
import shutil
import signal
import sqlite3
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
BACKEND, FRONTEND = PROJECT / "backend", PROJECT / "frontend"
DATA = PROJECT / "data" / "dev"
REAL = Path.home() / ".deepmind-query" / "deep_mind.db"
SETTINGS = REAL.with_name("dev-model.json")
PAGE = "http://127.0.0.1:5173"
ENGINE = "http://127.0.0.1:8000/health"


def prepare() -> Path:
    """第一次用时把依赖装好，以后直接跳过。"""
    python = BACKEND / ".venv" / "bin" / "python"
    if not python.exists():
        found = shutil.which("python3.14") or sys.exit("需要 Python 3.14，先运行：brew install python@3.14 node")
        print("第一次用，正在装引擎的依赖……")
        subprocess.run([found, "-m", "venv", BACKEND / ".venv"], check=True)
        subprocess.run([python, "-m", "pip", "install", "-q", "-r", BACKEND / "requirements-lock.txt"], check=True)
    if not shutil.which("npm"):
        sys.exit("需要 Node.js，先运行：brew install node")
    if not (FRONTEND / "node_modules").exists():
        print("第一次用，正在装界面的依赖……")
        subprocess.run(["npm", "ci"], cwd=FRONTEND, check=True)
    return python


def answers(url: str) -> bool:
    try:
        # 不走系统代理：开着代理软件时，本机地址也可能被转走
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(url, timeout=1):
            return True
    except OSError:
        return False


def copy_mine(target: Path) -> None:
    if not REAL.exists():
        sys.exit(f"没找到真正的对话：{REAL}")
    source, copy = sqlite3.connect(f"{REAL.as_uri()}?mode=ro", uri=True), sqlite3.connect(target)
    with copy:
        source.backup(copy)
    source.close()
    copy.close()


def settings_file() -> Path:
    """调试时填的密钥放在用户目录，不进项目文件夹。以前存在项目里的，搬过来。"""
    old = DATA / "model.json"
    if old.exists() and not SETTINGS.exists():
        SETTINGS.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        shutil.move(old, SETTINGS)
    return SETTINGS


def main() -> None:
    parser = argparse.ArgumentParser(description="在浏览器里调试 MindNova")
    parser.add_argument("--mine", action="store_true", help="把真正的对话复制一份来看")
    options = parser.parse_args()
    if answers(PAGE) or answers(ENGINE):
        sys.exit("5173 或 8000 端口已经有东西在用，可能上次的还没关")
    python = prepare()
    DATA.mkdir(parents=True, exist_ok=True)
    database = DATA / ("mine.db" if options.mine else "practice.db")
    if options.mine:
        copy_mine(database)
    settings = {
        "ENV_FILE": "", "DATABASE_URL": f"sqlite+aiosqlite:///{database}", "MODEL_SETTINGS_PATH": str(settings_file()),
        "LLM_PROVIDER": "", "OPENAI_API_KEY": "", "DEEPSEEK_API_KEY": "", "OPENAI_BASE_URL": "",
    }
    running = [
        subprocess.Popen(
            [python, "-m", "uvicorn", "app.main:app", "--reload", "--port", "8000", "--log-level", "warning"],
            cwd=BACKEND, env=os.environ | settings, start_new_session=True),
        subprocess.Popen(["npm", "run", "--silent", "dev", "--", "--strictPort"], cwd=FRONTEND, start_new_session=True),
    ]
    try:
        while not (answers(PAGE) and answers(ENGINE)):
            if any(process.poll() is not None for process in running):
                sys.exit("没能启动，原因见上面")
            time.sleep(0.3)
        print(f"\n已打开 {PAGE}　改代码会自动刷新，按 Ctrl+C 停止\n")
        webbrowser.open(PAGE)
        while all(process.poll() is None for process in running):
            time.sleep(0.5)
    except KeyboardInterrupt:
        print("\n已停止")
    finally:
        # 它们各自还会开子程序，要整组一起关，不然端口一直占着
        for process in running:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        for process in running:
            process.wait()


if __name__ == "__main__":
    main()
