#!/usr/bin/env bash
# 只检查这一个 Mac 应用。独立临时库，不启动网页服务，不调用真实提供方。
set -euo pipefail
cd "$(dirname "$0")"
APP="${1:?请传入 MindNova.app 的完整路径}"
: "${MINDNOVA_RECORD_DIR:?请指定本次测试的录制位置}"
[[ "$APP" == /* && "$(basename "$APP")" == MindNova.app ]]
[[ "$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$APP/Contents/Info.plist")" == local.deepmind-query ]]
[[ "$(cat "$APP/Contents/Resources/VERSION")" == "$(cat ../VERSION)" ]]
codesign --verify --deep --strict --verbose=1 "$APP"
MODE=--local-figures
DELAY=0.012
if [[ "${2:-}" == "--scroll" ]]; then MODE=--local-scroll; DELAY=0; fi
WORK="$(mktemp -d "${TMPDIR:-/tmp}/mindnova-mac-check-XXXXXX")"
WORK="$(cd "$WORK" && pwd -P)"
DATA="$WORK/data"
record="$(cd "$MINDNOVA_RECORD_DIR" && pwd -P)"
finish() {
  mkdir -p "$record/artifacts"
  if [[ -f "$DATA/scroll.json" ]]; then cp "$DATA/scroll.json" "$record/artifacts"; fi
  cp "$DATA"/*.png "$DATA"/*.html "$record/artifacts" 2>/dev/null || true
  rm -rf "$WORK"
}
trap finish EXIT
mkdir -m 700 "$DATA" "$WORK/home"
SOURCES=()
for file in Sources/*.swift; do [[ "$file" == */main.swift ]] || SOURCES+=("$file"); done
swiftc -swift-version 5 -target "$(uname -m)-apple-macosx15.0" "${SOURCES[@]}" Tests/*.swift -o "$WORK/app-check"
env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$WORK/home" CFFIXED_USER_HOME="$WORK/home" \
  TMPDIR="$WORK/" MINDNOVA_RECORD_DIR="$record" LANG=zh_CN.UTF-8 ENV_FILE="" \
  DATABASE_URL="sqlite+aiosqlite:///$DATA/check.db" MODEL_SETTINGS_PATH="$DATA/model.json" \
  UPDATE_DIR="$DATA/updates" UPDATE_URL=http://127.0.0.1:9/none LLM_PROVIDER=fake \
  OPENAI_API_KEY='' OPENAI_BASE_URL='' DEEPSEEK_API_KEY='' FAKE_CHUNK_DELAY="$DELAY" \
  "$WORK/app-check" "$APP" "$DATA" "$MODE"
test -s "$record/native/chapters.json"
test -s "$DATA/custom.html"
