#!/usr/bin/env python3
"""运行一次受限离线测试，或从标准输入读取 JSON 行。详见 testing/agent_protocol.md。"""

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYTHON = ROOT / "backend" / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
KEEP = (
    "PATH", "LANG", "LC_ALL", "LC_CTYPE", "SYSTEMROOT", "TMPDIR", "TEMP", "TMP", "HOME",
    "USERPROFILE", "PLAYWRIGHT_BROWSERS_PATH", "MINDNOVA_CHROMIUM", "MINDNOVA_RECORD_DIR",
)


def main() -> int:
    if not PYTHON.exists():
        print('{"id":null,"ok":false,"error":"unavailable"}')
        return 2
    entry = (
        "import os,sys; sys.path[:0]=[os.getcwd(), os.path.join(os.getcwd(),'backend')]; "
        "from testing.agent.protocol import main; sys.exit(main(sys.argv[1:]))"
    )
    environment = {name: os.environ[name] for name in KEEP if name in os.environ}
    try:
        return subprocess.call([str(PYTHON), "-I", "-B", "-X", "utf8", "-c", entry, *sys.argv[1:]],
                               env=environment, cwd=ROOT)
    except KeyboardInterrupt:
        return 4


if __name__ == "__main__":
    sys.exit(main())
