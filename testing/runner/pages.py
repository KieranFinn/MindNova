"""把界面做成静态文件，由测试引擎自己给出来。同样的源码只做一次，不用每次都等。"""

import hashlib
import os
import subprocess
from pathlib import Path

from testing.runner.sandbox import KEPT, ROOT, Blocked

FRONTEND = ROOT / "frontend"


def fingerprint() -> str:
    """源码和依赖清单的指纹。改了一个字就重新做。"""
    digest = hashlib.sha256()
    files = [path for path in sorted((FRONTEND / "src").rglob("*")) if path.is_file()]
    files += [path for name in ("index.html", "package-lock.json", "vite.config.ts", "tailwind.config.js", "postcss.config.js") if (path := FRONTEND / name).is_file()]
    files += [FRONTEND / "scripts" / name for name in ("figureBundles.mjs", "standalone.ts", "standalone.css")
              if (FRONTEND / "scripts" / name).is_file()]
    files += [path for path in sorted((FRONTEND / "public").rglob("*")) if path.is_file()]
    for path in files:
        digest.update(path.relative_to(FRONTEND).as_posix().encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()[:16]


def build(root: Path) -> Path:
    target = root / "pages" / fingerprint()
    if (target / "index.html").is_file():
        return target
    vite = FRONTEND / "node_modules" / "vite" / "bin" / "vite.js"
    if not vite.is_file():
        raise Blocked("界面的依赖没装好（frontend/node_modules），测试不会替你安装")
    done = subprocess.run(
        ["node", str(vite), "build", "--outDir", str(target), "--emptyOutDir", "--logLevel", "error"], cwd=FRONTEND,
        env={name: os.environ[name] for name in (*KEPT, "HOME") if name in os.environ}, capture_output=True, text=True, encoding="utf-8",
    )
    if done.returncode:
        raise Blocked(f"界面没做出来：{(done.stderr or done.stdout)[-800:]}")
    return target
