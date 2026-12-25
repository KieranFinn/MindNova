"""每次尝试一个全新的家：自己的数据库、设置、主目录、端口和进程。用户的对话和密钥一步也够不着。"""

import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[2]
_BIN = "Scripts/python.exe" if os.name == "nt" else "bin/python"
PYTHON = ROOT / "backend" / ".venv" / _BIN
OWNER = ".mindnova-test-owner"
PARTS = ("db", "settings", "home", "profile", "logs", "evidence", "snapshots", "updates")
# 只有这几样从外面带进来，密钥、代理、账号一概不带
KEPT = ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "SYSTEMROOT", "TMPDIR", "TEMP", "TMP")


class Blocked(RuntimeError):
    """环境不满足，不能开始。这不是测试失败，要如实说没有测。"""


def default_root() -> Path:
    return Path(tempfile.gettempdir()).resolve() / "mindnova-tests"


def forbidden() -> tuple[Path, ...]:
    """正式的数据和应用。连看都不看，只用来判断路径有没有落进去。"""
    home = Path(os.path.realpath(Path.home()))
    return home / ".deepmind-query", home / "Library", home / "Desktop", home / "Documents"


def inside(path: Path, root: Path) -> Path:
    """真正落到的地方必须在这次运行的目录里；用符号链接绕出去的也不行。"""
    real = Path(os.path.realpath(path))
    if not real.is_relative_to(os.path.realpath(root)):
        raise Blocked(f"这个位置在测试目录外面：{path}")
    return real


def check_root(root: Path) -> Path:
    real = Path(os.path.realpath(root))
    if any(real.is_relative_to(place) or place.is_relative_to(real) for place in forbidden()) or ROOT.is_relative_to(real):
        raise Blocked(f"测试目录不能放在这里：{root}")
    return real


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Sandbox:
    def __init__(self, folder: Path, owner: str):
        self.folder = folder
        self.owner = owner

    @classmethod
    def create(cls, root: Path, run_id: str, *names: str) -> "Sandbox":
        base = check_root(root)
        base.mkdir(parents=True, exist_ok=True, mode=0o700)
        folder = inside(base.joinpath(run_id, *names), base)
        if folder.exists():
            raise Blocked(f"这个目录已经有东西了，不覆盖：{folder}")
        folder.mkdir(parents=True, mode=0o700)
        (folder / OWNER).write_text(run_id, encoding="utf-8")
        for part in PARTS:
            (folder / part).mkdir(mode=0o700)
        box = cls(folder, run_id)
        box.path("settings", "model.json").write_text(json.dumps({
            "provider": "fake", "model": "deepseek-flash", "base_url": "https://api.deepseek.com", "api_key": None,
        }), encoding="utf-8")
        return box

    def path(self, *parts: str) -> Path:
        return inside(self.folder.joinpath(*parts), self.folder)

    @property
    def database(self) -> Path:
        return self.path("db", "main.db")

    def environment(self, **more: str) -> dict[str, str]:
        kept = {name: os.environ[name] for name in KEPT if name in os.environ}
        return {
            **kept,
            "HOME": str(self.path("home")), "USERPROFILE": str(self.path("home")), "XDG_CONFIG_HOME": str(self.path("home", ".config")),
            "PYTHONPATH": os.pathsep.join([str(ROOT), str(ROOT / "backend")]), "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1",
            "ENV_FILE": "", "LLM_PROVIDER": "", "DATABASE_URL": f"sqlite+aiosqlite:///{self.database}",
            "MODEL_SETTINGS_PATH": str(self.path("settings", "model.json")), "UPDATE_DIR": str(self.path("updates")),
            **({"LC_ALL": os.environ.get("LC_ALL") or "C.UTF-8"} if sys.platform == "linux" else {}),  # 否则浏览器认不出中文文件名
            "UPDATE_PLATFORM": "", "UPDATE_URL": "http://127.0.0.1:9/none", "NO_PROXY": "*",
            **more,
        }

    def discard(self) -> None:
        """只删带着自己记号的目录。"""
        marker = self.folder / OWNER
        if marker.is_file() and marker.read_text(encoding="utf-8") == self.owner:
            shutil.rmtree(self.folder)


class Engine:
    """这个沙箱自己的引擎进程。启动后先对过身份，确认连着的就是它，才开始测。"""

    def __init__(self, sandbox: Sandbox, load: tuple[str, ...] = (), pages: Path | None = None, **environment: str):
        self.sandbox = sandbox
        self.load = load
        self.pages = pages
        self.extra = environment
        self.token = secrets.token_hex(16)
        self.instance = ""
        self.process: subprocess.Popen[bytes] | None = None
        self.port = free_port()
        self.starts = 0

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self, wait: float = 30) -> None:
        if not PYTHON.exists():
            raise Blocked("引擎的运行环境没装好（backend/.venv），测试不会替你安装")
        self.starts += 1
        self.instance = str(uuid.uuid4())
        command = [str(PYTHON), "-m", "testing.runner.engine", "--port", str(self.port), "--run", self.sandbox.owner, "--instance", self.instance]
        if self.pages:
            command += ["--pages", str(self.pages)]
        for name in self.load:
            command += ["--load", name]
        with self.sandbox.path("logs", f"engine-{self.starts}.log").open("ab") as log:
            self.process = subprocess.Popen(
                command, cwd=ROOT, env=self.sandbox.environment(TEST_TOKEN=self.token, **self.extra),
                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
            )
        deadline = time.monotonic() + wait
        while True:
            if self.process.poll() is not None:
                raise Blocked(f"引擎没有启动起来，看 {self.sandbox.path('logs')}")
            try:
                hello = self.control("GET", "hello")
                break
            except httpx.HTTPError:
                if time.monotonic() > deadline:
                    self.stop()
                    raise Blocked("引擎一直没有回应") from None
                time.sleep(0.05)
        expected = {"run": self.sandbox.owner, "instance": self.instance, "pid": self.process.pid, "database": str(self.sandbox.database)}
        if wrong := {key: hello.get(key) for key, value in expected.items() if hello.get(key) != value}:
            self.stop()
            raise Blocked(f"连上的不是这次启动的引擎：{wrong}")

    def control(self, method: str, path: str, body: Any = None, timeout: float = 10) -> Any:
        response = httpx.request(
            method, f"{self.base}/__test__/{path}", json=body, headers={"x-test-token": self.token}, timeout=timeout, trust_env=False,
        )
        response.raise_for_status()
        return response.json()

    def alive(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def stop(self) -> None:
        if not self.process:
            return
        if self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
            try:
                self.process.wait(8)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(5)
        self.process = None
