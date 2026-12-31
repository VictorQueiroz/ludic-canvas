#!/usr/bin/env bash
# Checks the GitHub workflows: syntax, expressions and shell with actionlint, then
# token, injection and pinning mistakes with zizmor. Both are pinned by checksum.
set -euo pipefail
cd "$(dirname "$0")/../.."
version=1.7.12
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    platform=linux_amd64
    digest=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
    ;;
  Darwin-arm64)
    platform=darwin_arm64
    digest=aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f
    ;;
  *)
    echo "No pinned actionlint for this machine" >&2
    exit 1
    ;;
esac
folder=.toolchain/workflows
archive=$folder/actionlint_${version}_$platform.tar.gz
mkdir -p "$folder"
if [[ ! -f $archive ]]; then
  curl --fail --silent --show-error --location --retry 3 --output "$archive.tmp" \
    "https://github.com/rhysd/actionlint/releases/download/v$version/$(basename "$archive")"
  mv "$archive.tmp" "$archive"
fi
echo "$digest  $archive" | shasum -a 256 -c -
tar -xzf "$archive" -C "$folder" actionlint
"$folder/actionlint" -color
if [[ ! -x $folder/venv/bin/zizmor ]]; then
  python3 -m venv --clear "$folder/venv"
  "$folder/venv/bin/pip" install --quiet --require-hashes --only-binary :all: -r tools/ci/requirements.txt
fi
"$folder/venv/bin/zizmor" --offline --min-severity medium .github
echo "Verified: $(find .github/workflows -name '*.yml' | wc -l | tr -d ' ') workflows"
