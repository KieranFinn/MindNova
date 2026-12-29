"""把界面、引擎和 Python 装进一个应用，安装好，再在桌面放一个图标。

    bash desktop/build.sh                       # 做好并安装
    bash desktop/build.sh --only-build 文件夹     # 只做好放到那里，测试用
    bash desktop/build.sh --preview 文件夹        # 独立身份、独立数据，不替换已安装版

Apple Silicon 构建会读取指定的 llama.cpp 源码包，未提供时下载锁定的版本。权重不进应用。
"""

import argparse
import compileall
import importlib.metadata as metadata
import hashlib
import json
import os
import plistlib
import py_compile
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from packaging.requirements import Requirement

DESKTOP = Path(__file__).resolve().parent
PROJECT = DESKTOP.parent
NAME = "MindNova"
PREVIEW = "MindNova 图示预览"
OLD_NAME = "DeepMind Query"  # 改名前的旧版，用的是同一份对话
VERSION = f"{sys.version_info.major}.{sys.version_info.minor}"
PYTHON_HOME = Path(sys.base_prefix)
# 运行时用不到的：测试、另一套界面库、安装工具
UNUSED_STDLIB = {
    "test", "idlelib", "tkinter", "turtledemo", "ensurepip", "site-packages", "__pycache__",
    "lib2to3", "pydoc_data", "venv", f"config-{VERSION}-darwin", "turtle.py",
}
PACKAGES = [
    "aiosqlite", "anyio", "fastapi", "greenlet", "httptools", "httpx2", "pydantic", "pydantic-settings",
    "markdown-it-py", "sqlalchemy", "sse-starlette", "uvicorn", "uvloop",
]
SYSTEM = ("/usr/lib/", "/System/")
IDENTIFIER = plistlib.loads((DESKTOP / "Info.plist").read_bytes())["CFBundleIdentifier"]
RELEASE = (PROJECT / "VERSION").read_text(encoding="utf-8").strip()
REGISTER = (
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
)


def run(*command: object, **options) -> str:
    result = subprocess.run([str(part) for part in command], capture_output=True, text=True, **options)
    if result.returncode:
        raise SystemExit(f"这一步没成功：{' '.join(map(str, command))[:300]}\n{result.stdout}{result.stderr}")
    return result.stdout


def copy_python(resources: Path) -> None:
    source, target = PYTHON_HOME / "lib" / f"python{VERSION}", resources / "python" / "lib" / f"python{VERSION}"
    shutil.copytree(source, target, ignore=lambda _, names: UNUSED_STDLIB & set(names), symlinks=False)


def copy_packages(target: Path) -> None:
    """只装真正用到的包：从直接依赖出发，把它们依赖的也带上。"""
    done: set[str] = set()

    def add(name: str) -> None:
        key = re.sub(r"[-_.]+", "-", name).lower()
        if key in done:
            return
        done.add(key)
        package = metadata.distribution(name)
        for file in package.files or []:
            if ".." in file.parts or file.suffix == ".pyc":
                continue
            destination = target / file
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(package.locate_file(file), destination)
        for text in package.requires or []:
            requirement = Requirement(text)
            if requirement.marker is None or requirement.marker.evaluate({"extra": ""}):
                add(requirement.name)

    for name in PACKAGES:
        add(name)


def copy_backend(target: Path) -> None:
    ignore = shutil.ignore_patterns("__pycache__", ".DS_Store", "._*")
    for part in ("app", "domain", "infra", "services", "web"):
        shutil.copytree(PROJECT / "backend" / part, target / part, ignore=ignore)


def compile_python(resources: Path) -> None:
    """提前编译好，打开更快。应用包签名后不能改，所以不靠修改时间判断新旧。"""
    ok = compileall.compile_dir(
        resources, quiet=1, workers=0, invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH,
        stripdir=str(resources),
    )
    if not ok:
        raise SystemExit("有 Python 文件编译不过")


def dependencies(binary: Path) -> list[str]:
    lines = run("otool", "-L", binary).splitlines()[1:]
    return [line.split(" (")[0].strip() for line in lines if line.startswith("\t")]


def is_binary(path: Path) -> bool:
    if path.is_symlink() or not path.is_file():
        return False
    with path.open("rb", buffering=0) as stream:
        return stream.read(4) in (b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")


def bundle_libraries(contents: Path) -> None:
    """把 Homebrew 装的动态库也带进来，并改成在应用包里找。以后 brew 升级或删掉它们都不影响。"""
    frameworks = contents / "Frameworks"
    waiting = [path for path in contents.rglob("*") if is_binary(path)]
    while waiting:
        binary = waiting.pop()
        for library in dependencies(binary):
            if library.startswith(SYSTEM) or library.startswith("@") or Path(library).name == binary.name:
                continue
            name = f"libpython{VERSION}.dylib" if Path(library).name == "Python" else Path(library).name
            inside = frameworks / name
            if not inside.exists():
                shutil.copy2(os.path.realpath(library), inside)
                inside.chmod(0o755)
                run("install_name_tool", "-id", f"@rpath/{name}", inside)
                waiting.append(inside)
            run("install_name_tool", "-change", library, f"@executable_path/../Frameworks/{name}", binary)


def compile_programs(contents: Path, preview: bool = False) -> None:
    helpers, macos = contents / "Helpers", contents / "MacOS"
    helpers.mkdir()
    macos.mkdir()
    run(
        "clang", "-O2", "-Wall", "-Wno-unused-command-line-argument", f'-DPYVER="{VERSION}"',
        f"-I{PYTHON_HOME}/include/python{VERSION}", DESKTOP / "engine.c", PYTHON_HOME / "Python",
        "-mmacosx-version-min=15.0", "-o", helpers / "deepmind-engine",
    )
    run(
        "swiftc", "-O", "-swift-version", "5", "-target", f"{os.uname().machine}-apple-macosx15.0",
        *(["-D", "MINDNOVA_PREVIEW"] if preview else []),
        *sorted((DESKTOP / "Sources").glob("*.swift")), "-o", macos / (PREVIEW if preview else NAME),
    )


def sign(app: Path) -> None:
    """苹果芯片要求每个程序都有签名。这里用本机签名，没有开发者账号；从浏览器下载会被系统拦住，所以安装走 install.sh。"""
    inner = [path for path in app.rglob("*") if is_binary(path) and path.parent.name != "MacOS"]
    run("codesign", "--force", "--sign", "-", "--timestamp=none", *inner)
    run("codesign", "--force", "--sign", "-", "--timestamp=none", app)
    run("codesign", "--verify", "--deep", "--strict", app)


def check(app: Path) -> None:
    """确认它真的自给自足：没有哪个文件还指着外面，而且在空白环境里能启动。"""
    outside = [
        f"{path.relative_to(app)} → {library}"
        for path in app.rglob("*") if is_binary(path)
        for library in dependencies(path)
        if not library.startswith((*SYSTEM, "@"))
    ]
    if outside:
        raise SystemExit("还有文件依赖应用外面的东西：\n" + "\n".join(outside))
    # --help 不会加载模型、数据库和路由，需实际启动一次。空的标准输入让引擎就绪后自行退出。
    engine = app / "Contents" / "Helpers" / "deepmind-engine"
    with tempfile.TemporaryDirectory(prefix="mn-", dir="/tmp") as home:
        env = {"HOME": home, "CFFIXED_USER_HOME": home, "LLM_PROVIDER": "fake", "UPDATE_PLATFORM": "",
               "MODEL_SETTINGS_PATH": home + "/model.json", "DATABASE_URL": f"sqlite+aiosqlite:///{home}/check.db"}
        run(engine, "app.backup", "--help", env=env, cwd=home)
        ready = run(engine, "app.desktop", home + "/check.sock", env=env, cwd=home, input="", timeout=60)
        if "ready" not in ready.splitlines():
            raise SystemExit("应用包内的引擎未能正常启动")


def write_info(target: Path, preview: bool = False) -> None:
    """版本号只写在 VERSION 一处，做的时候填进来。"""
    info = plistlib.loads((DESKTOP / "Info.plist").read_bytes())
    info["CFBundleShortVersionString"] = info["CFBundleVersion"] = RELEASE
    if preview:
        info["CFBundleIdentifier"] = "local.mindnova.preview.interactive"
        info["CFBundleName"] = info["CFBundleDisplayName"] = info["CFBundleExecutable"] = PREVIEW
    target.write_bytes(plistlib.dumps(info))


def build(folder: Path, preview: bool = False) -> Path:
    run("npm", "run", "--silent", "build", "--", "--mode", "mac", cwd=PROJECT / "frontend")
    app = folder / f"{PREVIEW if preview else NAME}.app"
    if app.exists() or app.is_symlink():
        raise SystemExit("目标应用已存在，请选一个空文件夹")
    contents, resources = app / "Contents", app / "Contents" / "Resources"
    resources.mkdir(parents=True)
    (contents / "Frameworks").mkdir()
    compile_programs(contents, preview)  # 最容易出错的先做，错了马上知道
    if not preview and os.uname().machine == "arm64":
        from make_intent import build_intent
        build_intent(contents)
    copy_python(resources)
    copy_packages(resources / "packages")
    copy_backend(resources / "backend")
    if preview:
        # 仅预览包提供回环网页入口，沿用包内 Python 和签名资源，不需要本机源码。
        shutil.copy2(PROJECT / "scripts" / "preview_web.py", resources / "backend" / "preview_web.py")
    shutil.copytree(PROJECT / "frontend" / "dist", resources / "frontend")
    compile_python(resources)
    bundle_libraries(contents)
    write_info(contents / "Info.plist", preview)
    shutil.copy2(PROJECT / "VERSION", resources / "VERSION")
    shutil.copy2(DESKTOP / "AppIcon.icns", resources / "AppIcon.icns")
    sign(app)
    check(app)
    return app


def graphics_depot() -> None:
    """本机开发安装使用独立离线包源。用户开启的库单独保管，重装不改选择。"""
    if os.environ.get("MINDNOVA_GRAPHICS_URL"):
        return
    index = json.loads((PROJECT / "backend" / "infra" / "graphics_catalog.json").read_bytes())
    parent = Path.home() / ".deepmind-query" / "graphics"
    directory = parent / "depot"
    if directory.is_symlink() or parent.is_symlink():
        raise SystemExit("图形包目录指向符号链接，已停止。")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    for row in index:
        name = row["id"] + ".mglpack"
        content = (PROJECT / "graphics" / name).read_bytes()
        if len(content) != row["bytes"] or hashlib.sha256(content).hexdigest() != row["sha256"]:
            raise SystemExit("图形包与清单不一致：" + name)
        with tempfile.TemporaryDirectory(dir=directory) as staging:
            temp = Path(staging) / name
            temp.write_bytes(content)
            temp.replace(directory / name)


def install(app: Path) -> Path:
    """本机开发安装。测试与预览只构建到指定目录，不进入备份流程。"""
    home = Path("/Applications") if os.access("/Applications", os.W_OK) else Path.home() / "Applications"
    home.mkdir(exist_ok=True)
    target = home / "MindNova.app"
    if subprocess.run(["pgrep", "-f", f"/{OLD_NAME}.app/Contents/MacOS/"], capture_output=True).returncode == 0:
        raise SystemExit(f"改名前的 {OLD_NAME} 正开着，请先退出（⌘Q），再运行一次")
    return _replace(app, target)


def _replace(app: Path, target: Path) -> Path:
    import ctypes
    import fcntl
    import rollback

    home = target.parent

    def stopped():
        if subprocess.run(["pgrep", "-f", f"^{re.escape(str(target))}/Contents/(MacOS|Helpers)/"],
                          capture_output=True).returncode != 1:
            raise SystemExit(f"{NAME} 正开着，请先退出（⌘Q），再运行一次")

    with tempfile.TemporaryDirectory(prefix=".mn-install-", dir=home) as stage:
        incoming = Path(stage) / app.name
        run("ditto", app, incoming)
        if rollback.version(incoming) != RELEASE:
            raise SystemExit("待安装版本与本次构建不符")
        with open(rollback.private_root().parent / ".install.lock", "a", opener=lambda p, flags:
                  os.open(p, flags | os.O_NOFOLLOW, 0o600)) as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            stopped()
            original = target.lstat() if target.exists() else None
            if target.exists():
                rollback.version(target)
            graphics_depot()
            with rollback.preparing(target):
                stopped()
                if target.is_symlink() or (target.exists() != bool(original)) or (
                    original and not os.path.samestat(original, target.lstat())
                ):
                    raise SystemExit("安装位置已改变，没有替换")
                swap = ctypes.CDLL(None, use_errno=True).renamex_np
                if original:
                    # RENAME_SWAP 原子互换，旧包在安装及校验完成后随临时目录清理。
                    if swap(os.fsencode(incoming), os.fsencode(target), 2) != 0:
                        raise OSError(ctypes.get_errno(), "无法替换旧版")
                else:
                    incoming.rename(target)
                try:
                    check(target)
                    run(REGISTER, "-f", target)
                except BaseException:
                    if not original:
                        target.rename(incoming)
                    elif swap(os.fsencode(incoming), os.fsencode(target), 2) != 0:
                        rescued = home / (Path(stage).name + "-recovery")
                        incoming.rename(rescued)
                        raise SystemExit(f"启动检查失败，系统未能换回。原应用保留在 {rescued}")
                    raise
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description="做出 MindNova 应用")
    output = parser.add_mutually_exclusive_group()
    output.add_argument("--only-build", type=Path, metavar="文件夹", help="只做好放到这里，不安装")
    output.add_argument("--preview", type=Path, metavar="文件夹", help="独立预览版，不安装，不读取正式对话和连接")
    options = parser.parse_args()
    if options.preview:
        folder = options.preview.resolve()
        launcher = folder / "启动图示网页.command"
        if launcher.exists() or launcher.is_symlink():
            raise SystemExit("目标文件夹已有网页启动器，请选择空文件夹")
        app = build(folder, preview=True)
        with launcher.open("xb") as target:
            target.write((DESKTOP / "preview_web.sh").read_bytes())
        launcher.chmod(0o755)
        print(app)
        return
    if options.only_build:
        print(build(options.only_build.resolve()))  # 自检时会换文件夹，相对路径就找不到了
        return
    with tempfile.TemporaryDirectory(prefix="deepmind-build-") as folder:
        app = install(build(Path(folder)))
        print(f"已安装：{app}")
        if (app.parent / f"{OLD_NAME}.app").exists():
            print(f"改名前的 {OLD_NAME} 还留着，确认新版没问题后，自己把它拖进废纸篓就行，对话不受影响")
        print(run("swift", DESKTOP / "shortcut.swift", app, Path.home() / "Desktop").strip())


if __name__ == "__main__":
    main()
