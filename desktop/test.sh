#!/usr/bin/env bash
# 做一个应用出来，再用它自己的窗口和引擎从头到尾走一遍。不碰真正的对话，也不联网。
#   bash desktop/test.sh [放截图的文件夹]
set -euo pipefail
cd "$(dirname "$0")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/deep-mind-app-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

bash build.sh --only-build "$WORK" >/dev/null &
BUILD=$!
SOURCES=()
for file in Sources/*.swift; do [[ "$file" == */main.swift ]] || SOURCES+=("$file"); done
swiftc -swift-version 5 -target "$(uname -m)-apple-macosx15.0" "${SOURCES[@]}" Tests/*.swift -o "$WORK/app-check"
wait "$BUILD"

mkdir "$WORK/data"
DATABASE_URL="sqlite+aiosqlite:///$WORK/data/check.db" MODEL_SETTINGS_PATH="$WORK/data/model.json" \
  FAKE_CHUNK_DELAY=0.01 DEEPSEEK_API_KEY='' OPENAI_API_KEY='' OPENAI_BASE_URL='' LLM_PROVIDER='' \
  "$WORK/app-check" "$WORK/DeepMind Query.app" "$WORK/data" && RESULT=0 || RESULT=$?
if [[ $# -gt 0 ]]; then
  mkdir -p "$1"
  cp "$WORK"/data/*.png "$1"/ 2>/dev/null || true
fi
exit "$RESULT"
