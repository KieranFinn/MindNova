#!/usr/bin/env bash
# 一次跑完所有检查。互不依赖的同时跑，大约半分钟；有一项不过，整体就算不过。
# 期间会真的做一个应用出来，用几乎透明的窗口走一遍。中间有几秒会到前台来试鼠标，别在那时打字。
#   bash scripts/verify.sh
# 不联网，不碰 ~/.deepmind-query/ 里的真实对话，也不会用到真实密钥。
set -uo pipefail
cd "$(dirname "$0")/.."
LOGS="$(mktemp -d "${TMPDIR:-/tmp}/deep-mind-verify-XXXXXX")"
trap 'rm -rf "$LOGS"' EXIT

NAMES=() PIDS=()
check() {
  local name="$1"
  shift
  bash -c "$*" >"$LOGS/$name" 2>&1 &
  NAMES+=("$name")
  PIDS+=("$!")
}

check 规矩检查 'python3 scripts/check_rules.py'
check 测试系统自测 'backend/.venv/bin/python -m pytest -q -p no:cacheprovider -c backend/pytest.ini --rootdir . testing/tests'
check 固定案例 'python3 scripts/test_system.py run --suite regression'
check 后端测试 'cd backend && .venv/bin/python -m pytest -q -p no:cacheprovider'
check 前端单元测试 'cd frontend && npm run --silent test:unit'
check 做成应用再走一遍 'bash desktop/test.sh'
check 浏览器测试 'cd frontend && npm run --silent test:e2e'

FAILED=0
for index in "${!PIDS[@]}"; do
  name="${NAMES[$index]}"
  if wait "${PIDS[$index]}"; then
    summary="$(grep -E '条规矩|[0-9]+ passed|ℹ pass|^# pass|全部通过：案例|应用检查全部通过' "$LOGS/$name" | tail -1 | sed 's/^[[:space:]]*//')"
    printf '✓ %s  %s\n' "$name" "$summary"
  else
    FAILED=1
    printf '✗ %s\n' "$name"
    tail -60 "$LOGS/$name"
  fi
done
if [[ "$FAILED" == 0 ]]; then echo '全部通过'; else echo '有检查没通过，见上面 ✗ 的部分'; fi
exit "$FAILED"
