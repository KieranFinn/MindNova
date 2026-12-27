#!/usr/bin/env bash
# 做一个应用出来，再用它自己的窗口和引擎从头到尾走一遍。不碰真正的对话，也不联网：
# 连“新版”也是现做的，放在本机的假发布页上。
#   bash desktop/test.sh [放截图的文件夹]
set -euo pipefail
cd "$(dirname "$0")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/deep-mind-app-XXXXXX")"
SERVER=''
trap '[[ -z "$SERVER" ]] || kill "$SERVER"; rm -rf "$WORK"' EXIT

bash build.sh --only-build "$WORK" >/dev/null &
BUILD=$!
SOURCES=()
for file in Sources/*.swift; do [[ "$file" == */main.swift ]] || SOURCES+=("$file"); done
swiftc -swift-version 5 -target "$(uname -m)-apple-macosx15.0" "${SOURCES[@]}" Tests/*.swift -o "$WORK/app-check"
wait "$BUILD"

mkdir "$WORK/data" "$WORK/site" "$WORK/newer"

# 同一个应用，只把版本号改成 99.0
NEWER="$WORK/newer/MindNova.app"
ditto "$WORK/MindNova.app" "$NEWER"
plutil -replace CFBundleShortVersionString -string 99.0 "$NEWER/Contents/Info.plist"
echo 99.0 >"$NEWER/Contents/Resources/VERSION"
codesign --force --sign - --timestamp=none "$NEWER"
ditto -c -k --keepParent "$NEWER" "$WORK/site/new.zip"
rm -rf "$WORK/newer"
PORT="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
SITE="http://127.0.0.1:$PORT"
printf '{"version": "99.0", "notes": "测试用的新版", "packages": {"mac": {"url": "%s/new.zip", "size": %s, "sha256": "%s"}}}' \
  "$SITE" "$(stat -f %z "$WORK/site/new.zip")" "$(shasum -a 256 "$WORK/site/new.zip" | cut -d' ' -f1)" >"$WORK/site/latest.json"
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$WORK/site" >/dev/null 2>&1 &
SERVER=$!
DATABASE_URL="sqlite+aiosqlite:///$WORK/data/check.db" MODEL_SETTINGS_PATH="$WORK/data/model.json" \
  FAKE_CHUNK_DELAY=0.01 DEEPSEEK_API_KEY='' OPENAI_API_KEY='' OPENAI_BASE_URL='' LLM_PROVIDER='' \
  UPDATE_URL="$SITE/latest.json" UPDATE_DIR="$WORK/data/updates" \
  "$WORK/app-check" "$WORK/MindNova.app" "$WORK/data" && RESULT=0 || RESULT=$?
if [[ -n "${MINDNOVA_RECORD_DIR:-}" ]]; then
  mkdir -p "$MINDNOVA_RECORD_DIR/artifacts"
  cp "$WORK"/data/*.png "$MINDNOVA_RECORD_DIR/artifacts"/ 2>/dev/null || true
fi
if [[ $# -gt 0 ]]; then
  mkdir -p "$1"
  cp "$WORK"/data/*.png "$1"/ 2>/dev/null || true
fi
exit "$RESULT"
