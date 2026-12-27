#!/bin/bash
# 双击使用同目录、用户应用程序或系统应用程序中的独立图示预览。
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
here="$(cd "$(dirname "$0")" && pwd -P)"
name="MindNova 图示预览.app"
if [[ $# -eq 0 ]]; then
  set -- --open
elif [[ $# -ne 2 || "$1" != "--port" ]]; then
  echo "双击启动，或在终端中传入 --port 和端口号。"
  exit 2
fi
for app in "$here/$name" "$HOME/Applications/$name" "/Applications/$name"; do
  root="$app/Contents"
  runner="$root/Helpers/deepmind-engine"
  if [[ ! -x "$runner" || ! -f "$root/Resources/backend/preview_web.py" ]]; then continue; fi
  [[ "$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$root/Info.plist")" == "local.mindnova.preview.interactive" ]] || continue
  codesign --verify --strict --deep "$app"
  cd /
  exec env -i PATH="$PATH" HOME="$HOME" LANG="zh_CN.UTF-8" "$runner" preview_web "$@"
done
echo "请将 MindNova 图示预览.app 放在启动器旁边，或将它复制到应用程序文件夹。"
exit 1
