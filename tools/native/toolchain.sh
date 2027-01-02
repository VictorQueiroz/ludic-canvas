#!/usr/bin/env bash
# Records the tools that build the macOS host. Cached dependencies are only reused with the same ones.
set -euo pipefail
test "$(uname -m)" = arm64
mkdir -p build/native/ci
{
  sw_vers
  uname -m
  xcode-select -p
  xcodebuild -version
  xcrun --sdk macosx --show-sdk-version
  xcrun --sdk macosx --show-sdk-build-version
  xcrun clang --version
  cmake --version
  ninja --version
  python3 --version
  node --version
  node tools/native/angle.mjs --recipe
  # CMake's cached paths must match the restoring workspace.
  pwd -P
} | tee build/native/ci/toolchain.txt
digest=$(shasum -a 256 build/native/ci/toolchain.txt | cut -d ' ' -f 1)
printf 'digest=%s\n' "$digest" >> "$GITHUB_OUTPUT"
