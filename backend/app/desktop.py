"""应用里的引擎入口。不占端口：只在一个私有的本机套接字上应答；窗口程序退出，它就跟着退出。

    python -m app.desktop <套接字路径>

由 desktop/Sources/Engine.swift 启动，平时不用自己运行。
"""

import contextlib
import os
import signal
import subprocess
import sys
import threading

import uvicorn

# 只取这三个，别的环境变量一概不碰
SHELL_KEYS = ("DEEPSEEK_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL")
_MARK = "\x1e"


def ask_shell(names: list[str]) -> subprocess.Popen[str] | None:
    """双击打开的应用拿不到你在终端里设好的密钥，所以问一次登录 shell。"""
    shell = os.environ.get("SHELL")
    if not names or not shell:
        return None
    values = " ".join(f'"${name}"' for name in names)
    # 用不会出现在密钥里的记号隔开，shell 启动时打印的欢迎语就混不进来
    command = f"printf '\\036%s' {values}; printf '\\036'"
    try:
        return subprocess.Popen(
            [shell, "-ilc", command],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, errors="replace", start_new_session=True,
        )
    except OSError:
        return None


def read_answer(shell: subprocess.Popen[str] | None, names: list[str], timeout: float = 3.0) -> dict[str, str]:
    if shell is None:
        return {}
    try:
        output, _ = shell.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        # shell 的启动脚本卡住了，不能让应用陪着等；大不了在「设置」里填密钥
        # 连它启动的程序一起结束，否则它们占着输出，这里会一直等下去
        with contextlib.suppress(ProcessLookupError):
            os.killpg(shell.pid, signal.SIGKILL)
        shell.communicate()
        return {}
    parts = output.split(_MARK)
    values = parts[-len(names) - 1:-1] if len(parts) > len(names) + 1 else []
    return {name: value for name, value in zip(names, values) if value}


class Server(uvicorn.Server):
    async def startup(self, sockets=None) -> None:
        await super().startup(sockets=sockets)
        if self.started:
            if self.config.uds:
                os.chmod(self.config.uds, 0o600)
            print("ready", flush=True)  # 窗口程序在等这一行


def _follow_window(server: uvicorn.Server) -> None:
    """标准输入连着窗口程序。它正常退出也好、崩溃也好，这里都会读到结尾，不留下没人管的后台程序。"""
    sys.stdin.buffer.read()
    server.should_exit = True


def main() -> None:
    socket = sys.argv[1]
    names = [name for name in SHELL_KEYS if name not in os.environ]
    shell = ask_shell(names)
    # 载入这些比较慢，正好和上面那一步同时进行
    import fastapi  # noqa: F401
    import httpx2  # noqa: F401
    import sqlalchemy.ext.asyncio  # noqa: F401

    os.environ.update(read_answer(shell, names))
    from app.main import app  # 会读取配置，所以要等密钥就位

    app.state.research_owner = sys.platform == "darwin"
    if sys.platform == "darwin":
        from app.config import DATA_DIR, ROOT_DIR
        from infra.graphics_library import GraphicsLibrary

        depot = DATA_DIR / "graphics" / "depot"
        origin = os.environ.get("MINDNOVA_GRAPHICS_URL", "")
        try:
            app.state.graphics = GraphicsLibrary(DATA_DIR / "graphics" / "installed", depot, origin)
        except (ValueError, OSError):
            # 独立包源的配置或清单损坏不能阻断应用启动。
            app.state.graphics = None
    if sys.platform == "darwin" and os.uname().machine == "arm64":
        from infra.intent_weights import IntentWeights
        from infra.metal_intent import MetalIntent
        from services.embedded_intent import EmbeddedIntent

        helper = ROOT_DIR.parent / "Helpers" / "mindnova-intent"
        if ROOT_DIR.name == "Resources" and not (ROOT_DIR / "backend" / "preview_web.py").exists():
            weights = IntentWeights(DATA_DIR / "models" / "intent", DATA_DIR / "local-intent.json")
            app.state.embedded_intent = EmbeddedIntent(weights, MetalIntent(helper, weights))
    server = Server(uvicorn.Config(app, uds=socket, log_level="warning", timeout_graceful_shutdown=2))
    threading.Thread(target=_follow_window, args=(server,), daemon=True).start()
    try:
        server.run()
    finally:
        if os.path.exists(socket):
            os.remove(socket)


if __name__ == "__main__":
    main()
