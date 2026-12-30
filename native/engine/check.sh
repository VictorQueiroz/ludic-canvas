#!/usr/bin/env bash
# Linux x86-64 reference builds. The shipped Yoga module has its own build.
set -euo pipefail
cd "$(dirname "$0")/../.."
archive=wasi-sdk-34.0-x86_64-linux.tar.gz
sdk="$PWD/.toolchain/${archive%.tar.gz}"
digest=b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4
mkdir -p .toolchain/downloads
if [[ ! -f .toolchain/downloads/$archive ]]; then
  gh release download wasi-sdk-34 -R WebAssembly/wasi-sdk -p "$archive" --dir .toolchain/downloads
fi
echo "$digest  .toolchain/downloads/$archive" | sha256sum -c -
tar -xzf ".toolchain/downloads/$archive" -C .toolchain

node tools/engine/generate.ts --check
cmake --version
node --version
"${CXX:-clang++-18}" --version
"$sdk/bin/clang++" --version
cmake --fresh -S native/engine -B build/engine-host -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CXX_COMPILER="${CXX:-clang++-18}"
cmake --fresh -S native/engine -B build/engine-wasm -DCMAKE_BUILD_TYPE=Release \
  --toolchain "$sdk/share/cmake/wasi-sdk-p1.cmake"
for build in build/engine-host build/engine-wasm; do
  cmake --build "$build" --clean-first --parallel 2
  ctest --test-dir "$build" --output-on-failure
done

cmake --fresh -S native/engine -B build/engine-sanitize -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_COMPILER="${CXX:-clang++-18}" \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer"
cmake --build build/engine-sanitize --parallel 2
ASAN_OPTIONS=detect_leaks=1 ctest --test-dir build/engine-sanitize --output-on-failure
