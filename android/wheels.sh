#!/usr/bin/env bash
# 只构建引擎需要的两个原生包。编译工具装在临时环境，产物可在两次打包之间复用。
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-build/android/wheels}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

case "$(uname -s)" in
  Darwin) host=darwin-x86_64 ;;
  Linux) host=linux-x86_64 ;;
  *) echo "请在 macOS 或 Linux 上编译 Android 原生依赖" >&2; exit 1 ;;
esac
ndk="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
if [[ -z "$ndk" ]]; then
  ndk=$(python3.14 - "${ANDROID_HOME:?请设置 ANDROID_HOME}/ndk" <<'PY'
from pathlib import Path
import sys
entries = [p for p in Path(sys.argv[1]).glob('*') if p.name.replace('.', '').isdigit()]
if not entries:
    sys.exit('请安装 Android NDK 或指定 ANDROID_NDK_HOME')
print(max(entries, key=lambda p: tuple(map(int, p.name.split('.')))))
PY
  )
fi
NDK="$ndk/toolchains/llvm/prebuilt/$host/bin"
test -x "$NDK/llvm-ar" || { echo "未找到 NDK LLVM 工具" >&2; exit 1; }
for arch in aarch64 x86_64; do
  if ! rustup target list --installed | grep -qx "$arch-linux-android"; then
    echo "请先运行 rustup target add aarch64-linux-android x86_64-linux-android" >&2
    exit 1
  fi
done

python3.14 -m venv "$WORK/venv"
export PATH="$WORK/venv/bin:$PATH"
python3.14 -m pip install --quiet maturin==1.17.1 setuptools==84.2.1 wheel==0.48.0

# 原生源码和头文件校验后再解包。升级锁文件时应同时核对这里的校验值。
fetch() {
  curl --proto '=https' --proto-redir '=https' --retry 3 -fsSL "$1" -o "$2"
  python3.14 - "$2" "$3" <<'PY'
import hashlib, sys
with open(sys.argv[1], 'rb') as f:
    if hashlib.file_digest(f, 'sha256').hexdigest() != sys.argv[2]:
        sys.exit('原生依赖校验失败，请核对 Android 源码版本')
PY
}
version() { grep -i "^$1==" backend/requirements-lock.txt | cut -d= -f3; }
pypi=https://files.pythonhosted.org/packages
fetch "$pypi/3e/6e/0091f175ccd02b02bc8811bbcbcc6ac2e980be116e3b2f7a736ca322bf84/greenlet-$(version greenlet).tar.gz" \
  "$WORK/greenlet.tgz" 8e67c43bdfc88d5fee6db0d3e40175b362fc95fb85f0412d233b9b203c53a575
fetch "$pypi/fb/63/0ceb815a7762576027ce388544c573d440574f95afb1302a2496b96db548/pydantic_core-$(version pydantic_core).tar.gz" \
  "$WORK/core.tgz" 1e740886083ff95530d694e6a3f09ed914bcf92a496d16acd307c6c3484fc36d
mkdir "$WORK/core" "$WORK/wheels"
tar xzf "$WORK/core.tgz" -C "$WORK/core" --strip-components=1

# Python 3.14 在 Android 的最低目标是 API 24，应用本身从 API 26 开始。
python_version=3.14.6
remap=$(printf '\037%s' "--remap-path-prefix=$HOME=/build/home" "--remap-path-prefix=$WORK=/build/work" \
  "--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/build/cargo" "--remap-path-prefix=$(cd "$WORK" && pwd -P)=/build/work")
for arch in aarch64 x86_64; do
  if [[ $arch == aarch64 ]]; then
    abi=arm64_v8a
    digest=38bbe77d3167b5cd554e03b1021324926f09f3825202b065951dd7638e9c37e5
  else
    abi=x86_64
    digest=e04eb26607627e68d148f89de793372f54a345c91b13628567f24abcdd3bfa3e
  fi
  triple="$arch-linux-android"
  prefix="$WORK/$arch/prefix"
  fetch "https://www.python.org/ftp/python/$python_version/python-$python_version-$triple.tar.gz" "$WORK/python.tgz" "$digest"
  mkdir -p "$WORK/$arch/greenlet"
  tar xzf "$WORK/python.tgz" -C "$WORK/$arch"
  tar xzf "$WORK/greenlet.tgz" -C "$WORK/$arch/greenlet" --strip-components=1
  cc="$NDK/${triple}24-clang"
  flags="-Wl,-z,max-page-size=16384 -Wl,--strip-debug"
  (cd "$WORK/$arch/greenlet" && env _PYTHON_SYSCONFIGDATA_NAME="_sysconfigdata__android_$triple" \
    PYTHONPATH="$prefix/lib/python3.14" _PYTHON_HOST_PLATFORM="android-$arch" CC="$cc" CXX="$cc++" \
    LDSHARED="$cc -shared" LDCXXSHARED="$cc++ -shared -static-libstdc++" AR="$NDK/llvm-ar" \
    CPPFLAGS="-I$prefix/include/python3.14 -ffile-prefix-map=$WORK=/build/work" CFLAGS="-O2 -fPIC -g0 -D__BIONIC_NO_PAGE_SIZE_MACRO" \
    CXXFLAGS="-std=c++11 -O2 -fPIC -g0" LDFLAGS="$flags -L$prefix/lib -lpython3.14 -lm -Wl,--no-undefined -Wl,--no-rosegment" \
    python3.14 setup.py -q bdist_wheel --plat-name "android_24_$abi" --dist-dir "$WORK/wheels")

  key="$(tr 'a-z-' 'A-Z_' <<<"$triple")"
  (cd "$WORK/core" && env PYO3_CROSS=1 PYO3_CROSS_PYTHON_VERSION=3.14 PYO3_CROSS_LIB_DIR="$prefix/lib" \
    ANDROID_API_LEVEL=24 "CC_${triple//-/_}=$cc" "CARGO_TARGET_${key}_LINKER=$cc" \
    "CARGO_ENCODED_RUSTFLAGS=-Clink-arg=-Wl,-z,max-page-size=16384$remap" \
    maturin build --release --locked --strip --target "$triple" -i python3.14 --out "$WORK/wheels")
done
python3.14 android/trim_wheel.py "$WORK/wheels"
# 任一处理器构建失败都不替换之前可用的文件。
cp "$WORK/wheels/"*.whl "$OUT/"
ls -lh "$OUT/"*.whl
