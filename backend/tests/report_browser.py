"""浏览器测试专用。通过标准输入输出串行运行正式 ASGI 应用，不开放端口。"""
import asyncio
import json
import os
import sys
from tempfile import TemporaryDirectory

import httpx


async def serve(folder: str):
    # 应用导入时即读取设置。引擎不继承外部配置，不加载个人目录或任何密钥。
    os.environ.clear()
    os.environ.update(ENV_FILE="", LLM_PROVIDER="fake", ALLOWED_HOSTS='["test"]',
                      DATABASE_URL="sqlite+aiosqlite:///:memory:", MODEL_SETTINGS_PATH=folder + "/model.json")
    from app.deps import get_llm_client
    from app.main import app
    from infra.db import engine, init_db
    from tests.bigbang_helpers import ReportModel, _PAIRS

    answers = {q: a for pair in _PAIRS for q, a in pair}

    class Sample(ReportModel):
        def _answer(self, system, prompt):
            return answers.get(prompt) or super()._answer(system, prompt)

    app.dependency_overrides[get_llm_client] = lambda: Sample()
    await init_db()
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            print(json.dumps(_PAIRS), flush=True)
            for line in sys.stdin:
                method, path, body = json.loads(line)
                if not path.startswith("/api/v1/") or path.startswith("/api/v1/settings") and method != "GET":
                    raise ValueError("只运行隔离应用，不允许改设置。")
                response = await client.request(method, path, content=body, headers={"Content-Type": "application/json"})
                print(json.dumps({"status": response.status_code, "contentType": response.headers.get("content-type"),
                                  "body": response.text}), flush=True)
    finally:
        await engine.dispose()


if __name__ == "__main__":
    with TemporaryDirectory(prefix="mindnova-browser-") as scratch:
        asyncio.run(serve(scratch))
