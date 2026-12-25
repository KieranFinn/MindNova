#!/usr/bin/env bash
# 改名前就在用的 Mac，运行一次，把项目和应用都换成 MindNova：
#   curl -fsSL https://raw.githubusercontent.com/KieranFinn/MindNova/main/desktop/move.sh | bash
#
# 1. 把新项目下载到桌面的 MindNova-project；
# 2. 旧项目里你自己改过、还没上传的东西，合进新项目；合不了的单独放一个文件夹；
# 3. 装上最新的应用，桌面放一个图标。
# 旧的项目文件夹和旧应用都不动，对话也不碰，不上传任何东西。
set -euo pipefail

SITE="${MOVE_FROM:-https://github.com/KieranFinn/MindNova}"
DESK="${MOVE_DESK:-$HOME/Desktop}"
NEW="$DESK/MindNova-project"
LEFT="$DESK/MindNova-没能合并的改动"

# 全部包在函数里：脚本要是只下载到一半，就什么都不会执行
main() {
  command -v git >/dev/null && git --version >/dev/null 2>&1 || fail '还没有 git，先运行：xcode-select --install'
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/mindnova-move-XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT

  if [[ -e "$NEW" ]]; then
    echo "新项目已经在了，不重复下载：$NEW"
  else
    echo '正在下载新项目…'
    # 先在旁边做好再放过去，中途断了不会留下半个项目
    git clone -q "$SITE" "$WORK/new" || fail '新项目没下载成功，请检查网络后再试。'
    local old
    old="${1:-$(find_old)}"
    if [[ -n "$old" ]]; then carry "$old" "$WORK/new"; else echo '桌面上没找到旧项目，跳过合并。'; fi
    mv "$WORK/new" "$NEW"
    echo "新项目：$NEW"
  fi

  [[ -z "${MOVE_ONLY_PROJECT:-}" ]] || return 0
  quit_app
  bash "$NEW/desktop/install.sh" </dev/null
  local app=/Applications/MindNova.app
  [[ -e "$app" ]] || app="$HOME/Applications/MindNova.app"
  swift "$NEW/desktop/shortcut.swift" "$app" "$DESK" 2>/dev/null || echo '桌面图标没放成，可以从「应用程序」里打开。'
  echo '全部完成。'
}

# 桌面上往下找三层。有好几份就用最近动过的那份，别的列出来
find_old() {
  local found
  found="$(find "$DESK" -maxdepth 5 \( -name node_modules -o -name .venv -o -name MindNova-project \) -prune \
    -o -path '*/desktop/build.py' -print 2>/dev/null | while IFS= read -r file; do
      folder="${file%/desktop/build.py}"
      [[ -f "$folder/DESIGN.md" && -d "$folder/.git" ]] || continue
      printf '%s\t%s\n' "$(git -C "$folder" log -1 --format=%ct 2>/dev/null || echo 0)" "$folder"
    done | sort -rn | cut -f2-)"
  [[ "$(printf '%s\n' "$found" | wc -l)" -le 1 ]] || printf '找到好几份旧项目，用第一份：\n%s\n' "$found" >&2
  printf '%s\n' "$found" | head -1
}

# 逐个文件三方合并：你改之前的、你改过的、新项目里的。两个仓库的格式不同，git 没法直接合
carry() {
  local old="$1" new="$2" base file
  [[ -d "$old/.git" ]] || fail "$old 不是项目文件夹"
  echo "旧项目：$old"
  if ! base="$(git -C "$old" merge-base HEAD origin/main 2>/dev/null)"; then
    base="$(git -C "$old" rev-parse HEAD)"
    echo '  看不出哪些提交上传过，只合并还没提交的改动。'
  fi
  : >"$WORK/merged"; : >"$WORK/left"; : >"$WORK/deleted"
  { git -C "$old" diff --name-only --no-renames -z "$base"; git -C "$old" ls-files --others --exclude-standard -z; } >"$WORK/files"
  while IFS= read -r -d '' file; do
    if [[ ! -e "$old/$file" ]]; then
      [[ ! -e "$new/$file" ]] || echo "$file" >>"$WORK/deleted"
      continue
    fi
    [[ -f "$old/$file" && ! -L "$old/$file" ]] || continue
    if [[ -f "$new/$file" ]] && cmp -s "$old/$file" "$new/$file"; then continue; fi
    if git -C "$old" cat-file -e "$base:$file" 2>/dev/null; then
      git -C "$old" show "$base:$file" >"$WORK/base"
      if [[ -f "$new/$file" ]]; then
        cp "$new/$file" "$WORK/ours"
        if git merge-file -q "$WORK/ours" "$WORK/base" "$old/$file" 2>/dev/null; then
          cat "$WORK/ours" >"$new/$file"
          echo "$file" >>"$WORK/merged"
          continue
        fi
      fi
    elif [[ ! -e "$new/$file" ]]; then
      mkdir -p "$(dirname "$new/$file")"
      cp -p "$old/$file" "$new/$file"
      echo "$file" >>"$WORK/merged"
      continue
    fi
    mkdir -p "$(dirname "$LEFT/$file")"
    cp -p "$old/$file" "$LEFT/$file"
    echo "$file" >>"$WORK/left"
  done <"$WORK/files"
  show merged '你的改动已合进新项目（还没提交）：'
  show left "这些和新版改了同一处，没有硬合，你的版本放在「${LEFT##*/}」："
  show deleted '这些文件你在旧项目里删了，新项目里还留着：'
  [[ -s "$WORK/merged" || -s "$WORK/left" || -s "$WORK/deleted" ]] || echo '  旧项目里没有需要搬的改动。'
}

show() {
  [[ -s "$WORK/$1" ]] || return 0
  echo "  $2"
  sed 's/^/    /' "$WORK/$1"
}

# 好好退出正开着的应用；没退掉的话，后面的安装会提醒
quit_app() {
  ps -axo command= | sed -nE 's#^(/.*/(MindNova|DeepMind Query)\.app)/Contents/MacOS/.*#\1#p' | sort -u | while IFS= read -r app; do
    echo "正在退出 ${app##*/}…"
    osascript -e "tell application \"$app\" to quit" </dev/null >/dev/null 2>&1 || true
  done
  local tries=0
  while pgrep -f '/(MindNova|DeepMind Query)\.app/Contents/MacOS/' >/dev/null && [[ $tries -lt 20 ]]; do
    sleep 0.5
    tries=$((tries + 1))
  done
}

fail() { echo "✗ $1" >&2; exit 1; }

main "$@"
