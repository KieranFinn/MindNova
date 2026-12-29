#!/usr/bin/env bash
# 把项目做成应用。用法和说明见 build.py。
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# == 0 && "$OSTYPE" == darwin* ]]; then
  exec python3 -I -B scripts/clean_test_runs.py --run backend/.venv/bin/python -B desktop/build.py
fi
exec backend/.venv/bin/python desktop/build.py "$@"
