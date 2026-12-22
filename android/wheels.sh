#!/usr/bin/env bash
# 编译三个没有现成安卓版的 Python 包，放进 build/android/wheels。在 Linux 上运行，需要 Rust、安卓 NDK 和 Python 3.14。
#   bash android/wheels.sh
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$PWD/build/android/wheels"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"
PYTHON=3.14.6
API=24
NDK="$(ls -d "$ANDROID_HOME"/ndk/*/ | tail -1)toolchains/llvm/prebuilt/linux-x86_64/bin"
python -m pip install --quiet cibuildwheel==4.4.0 'maturin>=1.9,<2'

version() { grep -i "^$1==" backend/requirements-lock.txt | cut -d= -f3; }
source_of() { # 下载源码并解开
  python -m pip download --quiet --no-deps --no-binary :all: "$1==$(version "$1")" -d "$WORK/sdist" || return 1
  mkdir "$WORK/$1"
  tar xf "$WORK"/sdist/"$1"-*.tar.gz -C "$WORK/$1" --strip-components=1
}
for name in greenlet pydantic_core jiter; do source_of "$name"; done

(cd "$WORK/greenlet" && CIBW_BUILD='cp314-*' CIBW_TEST_SKIP='*' cibuildwheel --platform android --archs arm64_v8a,x86_64 --output-dir "$OUT" .)

# 两个 Rust 包：直接告诉编译器用官方安卓版 Python 的头文件和库
for arch in aarch64 x86_64; do
  triple="$arch-linux-android"
  mkdir "$WORK/$arch"
  curl -fsSL "https://www.python.org/ftp/python/$PYTHON/python-$PYTHON-$triple.tar.gz" | tar xz -C "$WORK/$arch"
  rustup target add "$triple"
  key="$(tr 'a-z-' 'A-Z_' <<<"$triple")"
  for name in pydantic_core jiter; do
    (cd "$WORK/$name" && env PYO3_CROSS=1 PYO3_CROSS_PYTHON_VERSION=3.14 PYO3_CROSS_LIB_DIR="$WORK/$arch/prefix/lib" \
      ANDROID_API_LEVEL=$API "CC_${triple//-/_}=$NDK/$triple$API-clang" "CARGO_TARGET_${key}_LINKER=$NDK/$triple$API-clang" \
      maturin build --release --target "$triple" -i python3.14 --out "$OUT")
  done
done
ls -l "$OUT"
