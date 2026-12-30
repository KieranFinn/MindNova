"""Windows 和安卓打包时共同的一步：把界面和引擎代码放到指定文件夹。

    python scripts/package_common.py <文件夹> [--python-packages | --android]
"""

import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
PARTS = ("app", "domain", "infra", "services", "web")
# 仅旧图谱评测和兼容测试使用。历史回放仍需 infra/repositories/graph_views.py。
LEGACY_GRAPH_SERVICES = (
    "discovery_service.py", "graph_views.py", "grouping.py",
    "relation_judge.py", "relation_service.py", "semantic_service.py",
)
# 运行时要用的包。版本取自 requirements-lock.txt，和 Mac 版、测试用的一致
PACKAGES = (
    "aiosqlite", "anyio", "fastapi", "greenlet", "httpx2", "markdown-it-py", "pydantic", "pydantic-settings",
    "sqlalchemy", "sse-starlette", "uvicorn",
)
# 界面只许用应用自己的文件，和 desktop/Sources/WebBridge.swift 里的规定一样
POLICY = (
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; "
    "object-src 'none'; base-uri 'none'; worker-src blob:; frame-src https://mindnova-preview.invalid"
)


def copy_frontend(target: Path, *, android: bool = False) -> None:
    shutil.copytree(PROJECT / "frontend" / "dist", target)
    if android:
        # Android 由 WebView 的本机资源响应设置策略。
        return
    page = target / "index.html"
    html = page.read_text(encoding="utf-8")
    meta = f'<meta http-equiv="Content-Security-Policy" content="{POLICY}" />'
    page.write_text(html.replace("<head>", f"<head>\n    {meta}", 1), encoding="utf-8")


def copy_backend(target: Path, *, android: bool = False) -> None:
    for part in PARTS:
        excluded = LEGACY_GRAPH_SERVICES if android and part == "services" else ()
        ignore = shutil.ignore_patterns("__pycache__", *excluded)
        shutil.copytree(PROJECT / "backend" / part, target / part, ignore=ignore)


def install_packages(target: Path) -> None:
    constraints = PROJECT / "backend" / "requirements-lock.txt"
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "--quiet", "--no-compile", "--target", str(target),
         "--constraint", str(constraints), *PACKAGES], check=True,
    )
    for folder in target.glob("bin"):
        shutil.rmtree(folder)


def main() -> None:
    out = Path(sys.argv[1])
    android = "--android" in sys.argv
    copy_frontend(out / ("assets/frontend" if android else "frontend"), android=android)
    copy_backend(out / "backend", android=android)
    if android:
        # 两个内嵌引擎使用同一份运行依赖。版本由打包工具统一取自锁文件。
        (out / "requirements.txt").write_text("\n".join(PACKAGES) + "\n", encoding="utf-8")
    if "--python-packages" in sys.argv:
        install_packages(out / "packages")


if __name__ == "__main__":
    main()
