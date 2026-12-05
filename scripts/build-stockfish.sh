#!/usr/bin/env bash
# 交叉编译 Stockfish（arm64 / Android），产出 app/src/main/jniLibs/arm64-v8a/libstockfish.so
# 取名 lib*.so 是为了让 AGP 当原生库打包，安装后落在 nativeLibraryDir，可以 chmod 直接执行。
set -euo pipefail

SF_TAG="${SF_TAG:-sf_17.1}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${RUNNER_TEMP:-/tmp}/fishy-stockfish"
SRC="$WORK/Stockfish-$SF_TAG"
OUT="$ROOT/app/src/main/jniLibs/arm64-v8a"

mkdir -p "$WORK"

if [ ! -d "$SRC" ]; then
  echo "==> 下载 Stockfish $SF_TAG"
  curl -fsSL --retry 5 --retry-delay 3 -o "$WORK/sf.tar.gz" \
    "https://github.com/official-stockfish/Stockfish/archive/refs/tags/${SF_TAG}.tar.gz"
  tar xzf "$WORK/sf.tar.gz" -C "$WORK"
fi

# 找 NDK：CI runner 一般预装，环境变量优先
NDK="${ANDROID_NDK_LATEST_HOME:-${ANDROID_NDK_HOME:-}}"
if [ -z "$NDK" ] || [ ! -d "$NDK" ]; then
  SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
  NDK="$(ls -d "$SDK"/ndk/* 2>/dev/null | sort -V | tail -1 || true)"
fi
if [ -z "$NDK" ] || [ ! -d "$NDK" ]; then
  echo "没找到 NDK" >&2
  exit 1
fi
echo "==> NDK: $NDK"

TOOLCHAIN="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin"
export PATH="$TOOLCHAIN:$PATH"
command -v aarch64-linux-android21-clang++

cd "$SRC/src"
echo "==> 编译 (armv8, 会顺带下载 NNUE 网络)"
make -j"$(nproc)" build ARCH=armv8 COMP=ndk SHELL=/bin/bash

mkdir -p "$OUT"
cp stockfish "$OUT/libstockfish.so"
"$TOOLCHAIN/llvm-strip" --strip-unneeded "$OUT/libstockfish.so" || true
ls -lh "$OUT/libstockfish.so"
