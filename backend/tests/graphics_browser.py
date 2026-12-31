"""浏览器集成测试使用的临时本机引擎，禁用外部配置，只有模型回复为合成输入。"""
import asyncio
import json
import os
from pathlib import Path
import socket
import sys
import tempfile


async def serve(home: Path, name: str, origin: str):
    # 在导入任何应用模块之前隔离配置、更新渠道、个人目录和数据库。
    settings = home / "fixture.json"
    os.environ.clear()
    os.environ.update(HOME=str(home), ENV_FILE="", MODEL_SETTINGS_PATH=str(settings),
                      DATABASE_URL="sqlite+aiosqlite:///" + str(home / "test.db"), FAKE_CHUNK_DELAY=".003",
                      CORS_ORIGINS=json.dumps([origin]))
    settings.write_text(json.dumps(dict(provider="openai", model="合成样例", base_url="http://127.0.0.1:1", api_key=None)))
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from app.config import settings as config
    from app.deps import get_llm_client
    from app.main import app
    from infra.llm_client import FakeLLMClient
    from fastapi import Request
    import uvicorn

    assert str(home) in config.database_url and not config.update_platform
    if name == "practice":
        from tests.practice_browser import install
        practice = install(app)

    def synthetic(request: Request):
        if name == "practice" and request.url.path.endswith("/practices"):
            return practice
        if request.url.path.endswith("/intent"):
            class Intent:
                async def chat_stream(self, messages, json_output=False):
                    task = messages[0]["content"].splitlines()[0].strip()
                    assert json_output and task in {"INTENT_CHAT_JSON", "INTENT_BRANCH_JSON", "INTENT_BRANCHES_JSON"}
                    yield json.dumps({"branches": []} if task == "INTENT_BRANCHES_JSON"
                                     else {"completion": None, "capsule": None})
            return Intent()

        if request.url.path.endswith("/illustrations/studio"):
            class Web:
                async def chat_stream(self, messages, json_output=False):
                    assert not json_output and "summary" in json.loads(messages[-1]["content"])
                    await asyncio.sleep(.4)
                    yield ('<!doctype html><html><body><script>Studio.plot({steps:3,draw(ctx,w,h,t,c){'
                           'ctx.fillStyle=c.accent;ctx.fillRect(w*t/4,0,10,10);return "连续变化"}})</script></body></html>')
            return Web()
        return FakeLLMClient("离线回答，先确定起点，调整参数，比较变化。",chunk_delay=.003)

    app.dependency_overrides[get_llm_client] = synthetic
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        listener.setblocking(False)
        cfg = uvicorn.Config(app, log_level="error", access_log=False, timeout_graceful_shutdown=2)
        server = uvicorn.Server(cfg)
        loop = asyncio.get_running_loop()

        def close():
            server.should_exit = True
            loop.remove_reader(sys.stdin)

        loop.add_reader(sys.stdin, close)
        task = asyncio.create_task(server.serve(sockets=[listener]))
        while not server.started and not task.done():
            await asyncio.sleep(.01)
        if server.started:
            print(f"http://127.0.0.1:{listener.getsockname()[1]}", flush=True)
        await task


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="mindnova-graphics-") as root:
        asyncio.run(serve(Path(root), *sys.argv[1:]))
