#!/usr/bin/env bash
# 检查已有独立包。预览程序与备份使用假主目录，不替换 /Applications 或访问正式库。
set -euo pipefail
cd "$(dirname "$0")"
APP="${1:?请传入独立预览版 .app 的完整路径}"
if [[ $# -gt 2 || ( $# -eq 2 && "${2:-}" != "--tour" && "${2:-}" != "--figures" ) ]]; then
  echo '用法：bash desktop/test_preview.sh "/路径/MindNova 图示预览.app" [--tour|--figures]' >&2
  exit 2
fi
if [[ $# == 2 && -z "${MINDNOVA_RECORD_DIR:-}" ]]; then
  echo '演示需要设置 MINDNOVA_RECORD_DIR，保存真实应用画面' >&2
  exit 2
fi
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist")" = 'local.mindnova.preview.interactive'
codesign --verify --deep --strict --verbose=1 "$APP"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/mindnova-preview-check-XXXXXX")"
cleanup() {
  if [[ -n "${MINDNOVA_RECORD_DIR:-}" ]]; then
    mkdir -p "$MINDNOVA_RECORD_DIR/artifacts"
    cp "$WORK"/data/*.png "$MINDNOVA_RECORD_DIR/artifacts/" 2>/dev/null || true
    cp "$WORK"/data/*.html "$MINDNOVA_RECORD_DIR/artifacts/" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT
mkdir -p "$WORK/data/home"
SOURCES=()
for file in Sources/*.swift; do [[ "$file" == */main.swift ]] || SOURCES+=("$file"); done
swiftc -swift-version 5 -target "$(uname -m)-apple-macosx15.0" -D MINDNOVA_PREVIEW "${SOURCES[@]}" Tests/*.swift -o "$WORK/preview-check"
# 所有干扰项都是故意设置的占位值。应用必须忽略外部地址、模型与数据库。
HOME="$WORK/data/home" CFFIXED_USER_HOME="$WORK/data/home" LLM_PROVIDER=openai \
  DATABASE_URL="sqlite+aiosqlite:///$WORK/should-not-exist.db" MODEL_SETTINGS_PATH="$WORK/never.json" \
  DEEPSEEK_API_KEY='synthetic-preview-test' OPENAI_API_KEY='synthetic-preview-test' OPENAI_BASE_URL='https://example.invalid' \
  UPDATE_PLATFORM=mac UPDATE_URL='http://127.0.0.1:9/none' "$WORK/preview-check" "$APP" "$WORK/data" "${2:-}"
test ! -e "$WORK/should-not-exist.db"
test ! -e "$WORK/never.json"
test ! -e "$WORK/data/home/.deepmind-query"
if [[ "${2:-}" == "--figures" ]]; then
  test -s "$MINDNOVA_RECORD_DIR/native/chapters.json"
  test -s "$WORK/data/custom.html"
  exit 0
fi
if [[ "${2:-}" == "--tour" ]]; then
  test -s "$MINDNOVA_RECORD_DIR/native/chapters.json"
  movie="$MINDNOVA_RECORD_DIR/向上抽象演示.mp4"
  test ! -e "$movie" && test ! -L "$movie" || { echo '请为演示使用新目录' >&2; exit 1; }
  ../backend/.venv/bin/python ../testing/recording/native.py "$MINDNOVA_RECORD_DIR/native" "$WORK/tour.mp4"
  mv -n "$WORK/tour.mp4" "$movie"
  test -s "$movie"
  echo "✓ 已录下独立预览版操作演示 $movie"
  echo '备份检查由常规预览验收执行'
  exit 0
fi
test "$(/usr/bin/sqlite3 -readonly "file:$WORK/data/backup.db?immutable=1" 'PRAGMA integrity_check')" = 'ok'
echo '✓ 独立目录与备份完整性均已检查'
