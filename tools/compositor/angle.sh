#!/usr/bin/env bash
# Puts ANGLE's libraries for Windows in .toolchain/angle. Browsers no longer ship a copy that works: Chrome
# and Edge link theirs in, the files beside Chromium export nothing, and Firefox's returns empty pictures.
# This Electron is from before that change.
set -euo pipefail
cd "$(dirname "$0")/../.."
version=v38.2.0
archive=electron-$version-win32-x64.zip
digest=4382b317dbbbc0bbf8a301304749324b88207218aac240b670f1c1247c2a02b0
mkdir -p .toolchain/downloads .toolchain/angle
if [[ ! -f .toolchain/downloads/$archive ]]; then
  gh release download "$version" -R electron/electron -p "$archive" --dir .toolchain/downloads
fi
echo "$digest  .toolchain/downloads/$archive" | sha256sum -c -
7z x -y -o.toolchain/angle ".toolchain/downloads/$archive" libEGL.dll libGLESv2.dll d3dcompiler_47.dll > /dev/null
ls .toolchain/angle/libEGL.dll .toolchain/angle/libGLESv2.dll
