#!/usr/bin/env bash
# 把项目做成应用。用法和说明见 build.py。
set -euo pipefail
cd "$(dirname "$0")/.."
exec backend/.venv/bin/python desktop/build.py "$@"
