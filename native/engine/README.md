# Engine contract

From a clean Linux x86-64 checkout run `bash native/engine/check.sh`.
Install CMake ≥3.28, Make, Clang 18, a C++23 standard library, the current
Node LTS from `.nvmrc`, tar, sha256sum and authenticated GitHub CLI.
CI uses Ubuntu 24.04 and explicitly requests clang++-18. A local
`CXX=clang++` override must pass the same language probe. Compiler versions
are printed alongside artifact sizes; compare sizes only with matching tools.

The script verifies the WASI SDK 34.0 Linux archive by SHA-256 and uses
its Clang 23.1.0, sysroot and wasm32-wasip1 toolchain for a single-thread
reactor. No emulation or native fallback is selected if compilation fails.
Both builds run the same byte-range contract, including addition overflow.
Node checks for imports and unshared memory before invoking the test export.
The test reactor is not a browser distribution or a replacement for
`assets/layout.wasm`; no part of this target runs during UI startup.
