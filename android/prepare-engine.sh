#!/usr/bin/env bash
# Stage the arm64 Snapdragon llama.cpp server into jniLibs.
# The executable is named libllama-server.so so Android extracts it
# into the native library directory, which is the path the app can run.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
CACHE="$ROOT/.engine-cache"
OUT="$ROOT/app/src/main/jniLibs/arm64-v8a"
TAG="b13171"
ARCHIVE="llama-${TAG}-bin-android-arm64-snapdragon.tar.gz"
URL="https://github.com/ggml-org/llama.cpp/releases/download/${TAG}/${ARCHIVE}"
SHA="6196a7780f2f0b417e900720a1621b05ad2ffc4529c6077a2ebab49b8ec1ef3c"
ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/27.2.12479018}"

mkdir -p "$CACHE" "$OUT"
TAR="$CACHE/$ARCHIVE"
if ! echo "$SHA  $TAR" | sha256sum -c - >/dev/null 2>&1; then
  curl -fL --retry 3 -o "$TAR.partial" "$URL"
  mv "$TAR.partial" "$TAR"
  echo "$SHA  $TAR" | sha256sum -c -
fi

STAGE="$CACHE/llama-${TAG}"
rm -rf "$STAGE"
mkdir -p "$STAGE"
tar -xzf "$TAR" -C "$STAGE" --strip-components=1

needed=(
  libllama-server-impl.so
  libllama-common.so
  libmtmd.so
  libllama.so
  libggml.so
  libggml-cpu.so
  libggml-rpc.so
  libggml-opencl.so
  libggml-hexagon.so
  libggml-base.so
  libggml-htp-v73.so
  libggml-htp-v75.so
  libggml-htp-v79.so
  libggml-htp-v81.so
  libggml-htp-v85.so
)

rm -rf "$OUT"
mkdir -p "$OUT"
cp "$STAGE/bin/llama-server" "$OUT/libllama-server.so"
for name in "${needed[@]}"; do
  cp "$STAGE/lib/$name" "$OUT/$name"
done

if [[ ! -f "$CACHE/libOpenCL.so" ]]; then
  HEADERS="$CACHE/OpenCL-Headers"
  LOADER="$CACHE/OpenCL-ICD-Loader"
  if [[ ! -d "$HEADERS/.git" ]]; then
    git clone --depth 1 https://github.com/KhronosGroup/OpenCL-Headers "$HEADERS"
  fi
  if [[ ! -d "$LOADER/.git" ]]; then
    git clone --depth 1 https://github.com/KhronosGroup/OpenCL-ICD-Loader "$LOADER"
  fi
  cmake -S "$LOADER" -B "$CACHE/opencl-build" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake" \
    -DANDROID_ABI=arm64-v8a \
    -DANDROID_PLATFORM=android-26 \
    -DOPENCL_ICD_LOADER_HEADERS_DIR="$HEADERS" \
    -DOPENCL_ICD_LOADER_BUILD_TESTING=OFF
  ninja -C "$CACHE/opencl-build"
  found="$(find "$CACHE/opencl-build" -name 'libOpenCL.so' -o -name 'libOpenCL.so.1' | head -n 1)"
  if [[ -z "$found" ]]; then
    echo "OpenCL ICD loader did not produce libOpenCL.so" >&2
    exit 1
  fi
  cp "$found" "$CACHE/libOpenCL.so"
fi
cp "$CACHE/libOpenCL.so" "$OUT/libOpenCL.so"

for lib in "$OUT"/*; do
  patchelf --set-rpath '$ORIGIN' "$lib"
  chmod 755 "$lib"
done

echo "Engine libraries ready in $OUT"
