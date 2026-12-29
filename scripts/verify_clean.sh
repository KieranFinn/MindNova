#!/usr/bin/env bash
# 发布前的最后一关：复制一份干净的源码，从零安装依赖，再跑全部检查。
# 能查出“只在我电脑上能跑”的问题。需要联网，几分钟；平时用 scripts/verify.sh 就够。
set -euo pipefail
SOURCE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERIFY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/deep-mind-clean-XXXXXX")"
trap 'rm -rf "$VERIFY_DIR"' EXIT
rsync -a \
  --exclude='.env' --exclude='.venv' --exclude='__pycache__' --exclude='.pytest_cache' \
  --exclude='node_modules' --exclude='dist' --exclude='test-results' --exclude='playwright-report' \
  --exclude='artifacts' --exclude='/data' \
  "$SOURCE_DIR/" "$VERIFY_DIR/"
python3 -m venv "$VERIFY_DIR/backend/.venv"
"$VERIFY_DIR/backend/.venv/bin/pip" install --quiet -r "$VERIFY_DIR/backend/requirements-lock.txt" &
PIP_PID=$!
(cd "$VERIFY_DIR/frontend" && npm ci && npx playwright install chromium)
wait "$PIP_PID"
bash "$VERIFY_DIR/scripts/verify.sh" --release
mkdir -p "$VERIFY_DIR/.migration-check"
(
  cd "$VERIFY_DIR/backend"
  .venv/bin/python -m scripts.generate_v1 --output "$VERIFY_DIR/.migration-check/v1.db"
  .venv/bin/python -m infra.migration \
    --source "$VERIFY_DIR/.migration-check/v1.db" \
    --target "$VERIFY_DIR/.migration-check/hybrid.db"
  .venv/bin/python -m infra.migration \
    --source "$VERIFY_DIR/.migration-check/v1.db" \
    --target "$VERIFY_DIR/.migration-check/hybrid.db"
)
echo '干净副本验证通过：全新安装、全部检查、做成应用、旧版数据迁移都没问题。'
