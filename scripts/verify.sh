#!/usr/bin/env bash
# 默认只跑离线冒烟。发布前用 --release 做完整检查，期间 Mac 窗口会短暂到前台。
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
unset MINDNOVA_RECORD_DIR MINDNOVA_E2E_VIDEO MINDNOVA_VIDEO
export PYTHONDONTWRITEBYTECODE=1
umask 077

usage() {
  echo 'bash scripts/verify.sh [--daily | --feature 文件.spec.ts[:行号] ... | --diagnose 文件.spec.ts[:行号] | --release | --demo 文件.spec.ts[:行号]]'
}
mode="${1:---daily}"
if [[ $# -gt 0 ]]; then shift; fi
case "$mode" in
  --help|-h) usage; exit 0 ;;
  --record) # 仅在明确要求完整录像时使用，保留原有回放导出入口。
    exec python3 scripts/test_system.py run --suite full-offline --record "$@" ;;
  --daily|--release) [[ $# == 0 ]] || { usage >&2; exit 2; } ;;
  --feature|--diagnose|--demo)
    [[ $# -gt 0 && ( "$mode" == --feature || $# == 1 ) ]] || { usage >&2; exit 2; }
    cases=()
    for name in "$@"; do
      name="${name#e2e/}"
      [[ "$name" =~ ^[a-zA-Z0-9_-]+\.spec\.ts(:[1-9][0-9]*)?$ && -f "frontend/e2e/${name%%:*}" ]] ||
        { echo "请指定 frontend/e2e 中的测试文件，可附行号：$name" >&2; exit 2; }
      cases+=("e2e/$name")
    done ;;
  *) usage >&2; exit 2 ;;
esac

if [[ "$mode" != --release ]]; then
  # Mac 的调试终端经常另设 TMPDIR。失败诊断统一放在本账户的系统临时目录。
  base="${TMPDIR:-/tmp}"
  if [[ "$OSTYPE" == darwin* && "$mode" != --demo ]]; then
    base="$(getconf DARWIN_USER_TEMP_DIR)" || exit 1
    [[ -n "$base" && -d "$base" ]] || exit 1
  fi
  run="$(mktemp -d "${base%/}/mindnova-check-XXXXXX")" || exit 1
  trap '[[ -e "$run/.keep" ]] || rm -rf "$run"' EXIT
  if [[ "$mode" == --daily ]]; then
    echo '日常检查 · 离线冒烟，不录屏'
    python3 scripts/test_system.py run --suite smoke --root "$run"
    status=$?
    if [[ $status != 0 ]]; then
      trap - EXIT
      printf '%s\n' 'daily' > "$run/.mindnova-failed"
      echo "本次失败报告保留在 $run"
    else
      echo '日常检查通过，退出时自动清理临时报告。'
    fi
    exit "$status"
  fi
  # 单独分配数据库和端口。关闭依赖项目，避免测一项设置就带出全部浏览器用例。
  ports="$(python3 -c 'import socket
sockets = [socket.socket(), socket.socket()]
for s in sockets: s.bind(("127.0.0.1", 0))
print(*(s.getsockname()[1] for s in sockets))')" || exit 1
  read -r E2E_PAGE_PORT E2E_ENGINE_PORT <<< "$ports"
  export E2E_PAGE_PORT E2E_ENGINE_PORT
  # 同一批只启动一次服务。仅在重现失败时才付出录制和追踪的开销。
  export MINDNOVA_RECORD_DIR="$run/session" MINDNOVA_E2E_VIDEO=off
  trace=off
  case "$mode" in
    --diagnose) export MINDNOVA_E2E_VIDEO=retain-on-failure; trace=retain-on-failure ;;
    --demo) export MINDNOVA_E2E_VIDEO=on ;;
  esac
  (cd frontend && npm run --silent test:e2e -- --no-deps --trace "$trace" --reporter=list "${cases[@]}")
  status=$?
  if [[ ( $status != 0 || "$mode" == --demo ) && -d "$run/session/browser" ]]; then
    trap - EXIT
    mv "$run/session/browser" "$run/browser" || exit 1
    rm -rf "$run/session"
    if [[ "$mode" == --demo ]]; then
      touch "$run/.keep"
    else
      printf '%s\n' "${mode#--}" > "$run/.mindnova-failed"
    fi
    echo "本次界面证据保留在 $run/browser"
  fi
  exit "$status"
fi

echo '发布检查 · 完整离线回归与 Mac 自测，不保留全程录像'
LOGS="$(mktemp -d "${TMPDIR:-/tmp}/deep-mind-verify-XXXXXX")" || exit 1
export LOGS
trap '[[ -e "$LOGS/.keep" ]] || rm -rf "$LOGS"' EXIT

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
check 固定案例 'python3 scripts/test_system.py run --suite regression --root "$LOGS/regression"'
check 后端测试 'cd backend && .venv/bin/python -m pytest -q -p no:cacheprovider'
check 前端单元测试 'cd frontend && npm run --silent test:unit'
check 做成应用再走一遍 'bash desktop/test.sh'
check 浏览器测试 'cd frontend && MINDNOVA_RECORD_DIR="$LOGS/e2e" MINDNOVA_E2E_VIDEO=off npm run --silent test:e2e'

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
