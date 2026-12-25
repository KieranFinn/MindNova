#!/usr/bin/env python3
"""自动化测试的统一入口。用法见 docs/testing.md。

    python3 scripts/test_system.py plan --suite full-offline   # 只看计划
    python3 scripts/test_system.py run --suite smoke           # 几秒
    python3 scripts/test_system.py run --suite full-offline    # 全部
"""

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYTHON = ROOT / "backend" / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def main() -> int:
    if not PYTHON.exists():
        print("引擎的运行环境没装好（backend/.venv），测试不会替你安装")
        return 2
    paths = os.pathsep.join([str(ROOT), str(ROOT / "backend")])
    command = [str(PYTHON), "-c", "import sys; from testing.runner.cli import main; sys.exit(main())", *sys.argv[1:]]
    try:
        return subprocess.run(command, cwd=ROOT, env={**os.environ, "PYTHONPATH": paths, "PYTHONDONTWRITEBYTECODE": "1"}).returncode
    except KeyboardInterrupt:
        return 4


if __name__ == "__main__":
    sys.exit(main())
