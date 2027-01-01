#!/usr/bin/env bash
# Run after native/engine/check.sh has verified and unpacked the Linux SDK.
set -euo pipefail
cd "$(dirname "$0")/../.."
export LC_WASI_SDK="$PWD/.toolchain/wasi-sdk-34.0-x86_64-linux"
"$LC_WASI_SDK/bin/clang++" --version
"$LC_WASI_SDK/bin/wasm-ld" --version

reference=build/wasm-reference
rm -rf "$reference"
mkdir -p build
work=$(mktemp -d "$PWD/build/wasm-check.XXXXXX")
trap 'rm -rf "$work"' EXIT
for pass in first second; do
  dir="$work/$pass"
  mkdir -p "$dir/assets"
  cmake -S . -B "$dir/layout" --toolchain "$PWD/cmake/toolchains/wasm32-wasip1.cmake" \
    -DCMAKE_BUILD_TYPE=Release -DLC_ASSET_DIR="$dir/assets"
  cmake --build "$dir/layout" --parallel 2
  node tools/fontgen/build-wasm.mjs "$dir/fontgen" "$dir/assets"
  cmake -S native/compositor -B "$dir/compositor" --toolchain "$LC_WASI_SDK/share/cmake/wasi-sdk-p1.cmake" \
    -DCMAKE_BUILD_TYPE=MinSizeRel
  cmake --build "$dir/compositor" --parallel 2
  cp "$dir/compositor/compositor.wasm" "$dir/assets"
done

# Only offer reference bytes for adoption once both clean builds agree.
for module in layout.wasm fontgen.wasm compositor.wasm; do
  cmp "$work/first/assets/$module" "$work/second/assets/$module"
done
echo "Verified: two identical clean builds of each module"
mv "$work/first/assets" "$reference"
shasum -a 256 "$reference"/*.wasm
status=0
for module in layout.wasm fontgen.wasm compositor.wasm; do
  if cmp "$reference/$module" "assets/$module"; then
    echo "Verified: assets/$module matches"
  else
    status=1
  fi
done
exit "$status"
