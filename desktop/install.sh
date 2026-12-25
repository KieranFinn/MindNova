#!/usr/bin/env bash
# 下载最新的 Mac 版并装好。在终端里运行：
#   curl -fsSL https://raw.githubusercontent.com/KieranFinn/MindNova/main/desktop/install.sh | bash
# 应用没有苹果的付费签名，用浏览器下载会被系统拦住，所以第一次用这个装；以后在应用里点更新就行。
# 对话在 ~/.deepmind-query/，这里不碰。
set -euo pipefail

# 全部包在函数里：脚本要是只下载到一半，就什么都不会执行
main() {
  local site="${UPDATE_URL:-https://github.com/KieranFinn/MindNova/releases/latest/download/latest.json}"
  local name='MindNova.app' home=/Applications

  [[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || fail '这个安装包只支持苹果芯片的 Mac。'
  [[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 15 ]] || fail '需要 macOS 15 或更新的系统。'
  [[ -w "$home" ]] || home="$HOME/Applications"
  home="${INSTALL_DIR:-$home}"
  mkdir -p "$home"
  # 改名前的旧版用的是同一份对话，也不能同时开着
  if pgrep -f "/(MindNova|DeepMind Query)\.app/Contents/MacOS/" >/dev/null; then fail '应用正开着，请先退出（⌘Q），再运行一次。'; fi
  if [[ -e "$home/$name" && "$(read_plist "$home/$name/Contents/Info.plist" CFBundleIdentifier)" != local.deepmind-query ]]; then
    fail "$home/$name 是另一个应用，没有动它。"
  fi

  WORK="$(mktemp -d "$home/.deepmind-query-install-XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT
  echo '正在下载…'
  curl -fsSL --retry 3 "$site" -o "$WORK/latest.json" || fail '连不上 GitHub，请检查网络后再试。'
  curl -fL --retry 3 --progress-bar "$(read_plist "$WORK/latest.json" packages.mac.url)" -o "$WORK/app.zip" || fail '下载中途断开了，请再运行一次。'
  [[ "$(shasum -a 256 "$WORK/app.zip" | cut -d' ' -f1)" == "$(read_plist "$WORK/latest.json" packages.mac.sha256)" ]] \
    || fail '下载的内容和发布的对不上，请再运行一次。'
  ditto -x -k "$WORK/app.zip" "$WORK/new"
  codesign --verify --deep --strict "$WORK/new/$name" || fail '下载的应用不完整，请再运行一次。'

  if [[ -e "$home/$name" ]]; then mv "$home/$name" "$WORK/old.app"; fi
  if ! mv "$WORK/new/$name" "$home/$name"; then
    if [[ -e "$WORK/old.app" ]]; then mv "$WORK/old.app" "$home/$name"; fi
    fail '没能放进去，还是原来的样子。'
  fi
  echo "已安装 $(read_plist "$WORK/latest.json" version)：$home/$name"
  if [[ -e "$home/DeepMind Query.app" ]]; then echo '改名前的 DeepMind Query 还留着。确认新版没问题后，自己把它拖进废纸篓就行，对话不受影响。'; fi
  [[ -n "${INSTALL_DIR:-}" ]] || open "$home/$name"
}

# plutil 也认得 JSON，不用另外装工具
read_plist() { plutil -extract "$2" raw -o - "$1"; }
fail() { echo "✗ $1" >&2; exit 1; }

main
