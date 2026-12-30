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
    from tests.graphics_examples import CASES, description, explanation
    from fastapi import Request
    import uvicorn

    assert str(home) in config.database_url and not config.update_platform
    if name == "practice":
        from tests.practice_browser import install
        practice = install(app)
    if name == "probes":
        # 引入样例会带上测试专用的环境变量，取出数据后还原，后面还要按本机配置发第二次请求。
        kept = dict(os.environ)
        from tests.test_probes import pendulums
        experiment = json.dumps(pendulums())
        os.environ.clear()
        os.environ.update(kept)
    _, control, _, follow, changed, *_ = CASES["gradient" if name in ("practice","probes","story") else name]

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

        if name == "story" and request.url.path.endswith(("/illustrations", "/lesson")):
            class Late:
                """画面先到，讲解隔一会儿才来，而且第一次写坏了。"""
                async def chat_stream(self, messages, json_output=False):
                    if request.url.path.endswith("/lesson"):
                        yield json.dumps({"mel": explanation("gradient")}, ensure_ascii=False)
                        return
                    yield json.dumps(description("gradient"), ensure_ascii=False)[:-1]
                    yield ',"mel":{'
                    yield '"given":"'
                    await asyncio.sleep(4)
                    yield '没写完'
            return Late()

        if request.url.path.endswith("/illustrations") or name == "probes" and request.url.path.endswith("/lesson"):
            class Plan:
                async def chat_stream(self, messages, json_output=False):
                    data = json.loads(messages[-1]["content"])
                    assert data["target"]["question"] and data["target"]["answer"]
                    if name == "probes":
                        reply = json.loads(experiment)
                        if "figure" in data:
                            reply = {"probes": reply["logic"]["probes"], "predictions": reply["mel"]["predictions"]}
                    else:
                        reply = {**description(name), "mel":explanation(name)}
                    yield json.dumps(reply, ensure_ascii=False)
            return Plan()

        class Chat(FakeLLMClient):
            def _answer(self, system, prompt):
                if prompt == follow:
                    patch = json.dumps({"kind": "patch", "params": {control: changed}})
                    return "离线回答，调整指定值。\n```mindnova\n" + patch + "\n```\n请比较前后。"
                return super()._answer(system, prompt)
        return Chat()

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
