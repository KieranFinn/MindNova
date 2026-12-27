#!/usr/bin/env python3
"""本机图示预览。给打包好的网页和专用引擎使用同一个回环端口，拒绝其它网站发来的请求。"""
import argparse
import http.client
import os
import socket
import sys
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUNDLED = Path(__file__).resolve().parent.name == "backend"
HOST = "127.0.0.1"
VERSION = (ROOT / "VERSION").read_text().strip()
IDENTITY = "MindNova-local-figures-" + VERSION
POLICY = ("default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
          "font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-src 'none'; worker-src blob:; "
          "frame-ancestors 'none'; form-action 'none'")


def configure(home: Path) -> Path:
    folder = home / "Library" / "Application Support" / "MindNova 图示网页预览"
    if folder.is_symlink():
        sys.exit("预览目录应是独立文件夹。")
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    if any((folder / name).is_symlink() for name in ("preview.db", "model.json", "updates")):
        sys.exit("预览数据不能指向外部文件。")
    kept = {key: os.environ[key] for key in ("LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TZ") if key in os.environ}
    os.environ.clear()
    os.environ.update(kept, PATH="/usr/bin:/bin:/usr/sbin:/sbin", HOME=str(folder), ENV_FILE="", LLM_PROVIDER="fake",
                      CORS_ORIGINS="[]", ALLOWED_HOSTS='["127.0.0.1"]', FAKE_CHUNK_DELAY="0.018",
                      MODEL_SETTINGS_PATH=str(folder / "model.json"), UPDATE_DIR=str(folder / "updates"),
                      UPDATE_PLATFORM="", UPDATE_URL="http://127.0.0.1:9/none",
                      DATABASE_URL="sqlite+aiosqlite:///" + str(folder / "preview.db"))
    return folder


def build_site(port: int, assets: Path):
    from starlette.datastructures import Headers, MutableHeaders
    from starlette.responses import PlainTextResponse
    from starlette.staticfiles import StaticFiles

    sys.path.insert(0, str(ROOT / "backend"))
    from app.main import app

    app.mount("/", StaticFiles(directory=str(assets), html=True), name="preview")
    trusted = f"{HOST}:{port}"
    origin = "http://" + trusted

    async def local(scope, receive, send):
        if scope["type"] != "http":
            return await app(scope, receive, send)
        headers = Headers(scope=scope)
        path = scope["path"]
        sensitive = path != "/" and path != "/index.html" and not path.startswith("/assets/")
        blocked = (headers.get("host") != trusted or headers.get("origin", origin) != origin
                   or (sensitive and headers.get("sec-fetch-site", "none") not in ("same-origin", "none"))
                   or path in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"))
        if blocked:
            return await PlainTextResponse("请从本地预览页访问。", status_code=403)(scope, receive, send)

        async def protect(message):
            if message["type"] == "http.response.start":
                h = MutableHeaders(scope=message)
                h["X-MindNova-Preview"] = IDENTITY
                h["Content-Security-Policy"] = POLICY
                h["Referrer-Policy"] = "no-referrer"
                h["Cross-Origin-Resource-Policy"] = "same-origin"
                h["X-Content-Type-Options"] = "nosniff"
                immutable = path.startswith("/assets/") and message["status"] == 200
                h["Cache-Control"] = "private,max-age=31536000,immutable" if immutable else "no-store"
            await send(message)
        await app(scope, receive, protect)
    return local


def already_serving(port: int) -> bool:
    connection = http.client.HTTPConnection(HOST, port, timeout=1)
    try:
        connection.request("GET", "/health")
        result = connection.getresponse()
        return result.status == 200 and result.getheader("X-MindNova-Preview") == IDENTITY
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description="MindNova 图示网页预览")
    parser.add_argument("--port", type=int, default=5313)
    parser.add_argument("--open", action="store_true", help="启动后用浏览器打开预览")
    if not BUNDLED:
        parser.add_argument("--assets", type=Path, default=ROOT / "frontend" / "dist")
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error("端口号应在 1024 与 65535 之间")
    assets = (ROOT / "frontend" if BUNDLED else args.assets).resolve()
    if not (assets / "index.html").is_file() or not (assets / "assets").is_dir():
        sys.exit("没有找到打包后的网页，请先在 frontend 中运行 npm run build。")
    os.umask(0o077)
    url = f"http://{HOST}:{args.port}/"
    # 预先独占端口，避免打开其它程序使用的地址。
    listener = socket.socket(socket.AF_INET)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        listener.bind((HOST, args.port))
    except OSError:
        listener.close()
        if not already_serving(args.port):
            sys.exit("端口正在被其他程序使用，请选择不同的端口。")
        print("图示预览已在运行", url, flush=True)
        if args.open:
            webbrowser.open(url)
        return
    configure(Path.home())
    import uvicorn

    class Local(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets=sockets)
            if self.started:
                print("MindNova " + VERSION + " 图示预览", url, flush=True)
                print("数据与正式版分开保存。按 Control+C 停止网页服务。", flush=True)
                if args.open:
                    webbrowser.open(url)

    site = build_site(args.port, assets)
    config = uvicorn.Config(site, host=HOST, port=args.port, proxy_headers=False, access_log=False,
                            log_level="warning", server_header=False, timeout_graceful_shutdown=5)
    with listener:
        Local(config).run(sockets=[listener])


if __name__ == "__main__":
    main()
