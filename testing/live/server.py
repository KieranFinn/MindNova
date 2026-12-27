"""只监听本机临时端口。要求每个请求来自配对的自动化浏览器，真实凭据只活在这个进程。"""
import argparse
import json
import os
import secrets
from pathlib import Path
from types import SimpleNamespace

import httpx
import uvicorn
from starlette.responses import Response
from starlette.staticfiles import StaticFiles

from testing.live.guard import Budget, MODEL, ORIGIN, guard
from testing.runner.engine import follow_parent


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--pages", required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--ledger")
    source.add_argument("--recording")
    parser.add_argument("--scenario", choices=["roots", "analysis", "discovery", "figures", "figure-extras", "figure-focus", "figure-grounded"], required=True)
    parser.add_argument("--rate", type=float, default=0)
    args = parser.parse_args()
    follow_parent(os.getppid())
    secret = os.environ.pop("LIVE_HEADER")
    folder = Path(args.pages).parent.parent
    if args.recording:
        from testing.recording.bundle import load
        from testing.recording.replay import Playback, ReplayTransport
        from testing.runner.probe import Probe, guard_network

        if "LIVE_MODEL_CREDENTIAL" in os.environ:
            raise RuntimeError("回放不接受真实凭据")
        probe = Probe()
        guard_network(probe)
        checksum, tapes = load(Path(args.recording), args.scenario, MODEL, ORIGIN)
        deck = Playback(tapes, rate=args.rate)
        key = "offline-sample"
        transport = lambda: ReplayTransport(deck, ORIGIN)
    else:
        key = os.environ.pop("LIVE_MODEL_CREDENTIAL")
        budget = Budget(Path(args.ledger), folder.name)
        transport = lambda: guard(budget, folder=folder / "cassettes")
    if not key or not secret:
        raise RuntimeError("缺少单独的测试授权")
    from app.main import app
    from app import deps
    from app.config import settings
    from domain.model_settings import ModelSettings
    from infra import llm_client
    from infra.settings_store import FileModelSettingsStore

    if args.recording and args.scenario == "figures":
        from testing.recording.figure_prompts import use_recorded_descriptions
        use_recorded_descriptions()

    if args.recording and args.scenario == "figure-focus":
        # 原样还原核算提示加入前的请求和原始错误文本，只限该离线历史样本。仍逐项核对指纹。
        from services import figure_explanations, figure_prompt
        figure_explanations.prepare = figure_prompt.prepare

    def connection():
        return FileModelSettingsStore(
            settings.model_settings_path, defaults=ModelSettings("openai", MODEL, ORIGIN),
            locked=True, environment_keys={ORIGIN: key},
        )

    def client(**kwargs):
        # SDK 的请求、解析和流处理均走产品适配器，传输层验证每次出站并采集供应商报告的 token 数。
        return httpx.AsyncClient(
            transport=transport(), timeout=kwargs["timeout"], follow_redirects=False, trust_env=False,
        )

    app.dependency_overrides[deps.get_settings_store] = connection
    llm_client.httpx = SimpleNamespace(AsyncClient=client)
    pages = StaticFiles(directory=args.pages, html=True)

    async def dispatch(scope, receive, send):
        if scope["type"] == "lifespan":
            # Uvicorn 正常停服后会重新触发 SIGTERM。必须在交还生命周期前保存。
            try:
                return await app(scope, receive, send)
            finally:
                if args.recording:
                    report = deck.summary() | {"manifest": checksum, "blocked": len(probe.blocked)}
                    (folder / "replay.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        token = dict(scope.get("headers", [])).get(b"x-live-check", b"")
        path = scope["path"]
        if not secrets.compare_digest(token, secret.encode()) or (path.startswith("/api/v1/settings") and scope["method"] != "GET"):
            await Response(status_code=403)(scope, receive, send)
            return
        if path in ("/health", "/api/v1/regions") or path.startswith("/api/"):
            return await app(scope, receive, send)
        return await pages(scope, receive, send)

    uvicorn.run(dispatch, host="127.0.0.1", port=args.port, access_log=False, log_level="warning", timeout_graceful_shutdown=3)


if __name__ == "__main__":
    main()
