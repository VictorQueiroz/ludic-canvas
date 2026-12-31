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

## Lifetimes

Import the engine adapter once per execution realm. The first compiled module
instantiates the reactor for that thread; pass compiled modules, not instances
or handles, to workers. Root IDs are instance-local, monotonic and never
recycled. Each operation names its root. A node also carries its owner, slot
and generation. Zero is invalid; exhausted counters fail rather than wrap.
Slots can be reused but a stale handle cannot address their new occupants.

Each successful insertion transfers two optional release obligations to the
root: unsubscribe first, then release the external resource. External owners
keep the contexts alive through release. On insertion failure they retain both
obligations. Removal invalidates the handle before cleanup. Disposal unlinks
the entire root before cleanup; repeated disposal returns false. The engine
releases remaining roots on native destruction; hosts must explicitly dispose
roots before dropping a reactor or terminating a worker.

A root owns its scratch buffer. Borrow only until the next operation on that
root; write bytes before reading them. Never retain JS views across **any**
engine call: growth caused by another root can detach them. Reacquire from
the current memory buffer and copy data needed asynchronously.

The check script also runs ASan, UBSan and leak detection. The contract
interleaves 512 create/reuse/dispose cycles with a surviving root per run;
allocation counts cover live scene, slot and scratch blocks, not allocator
high-water marks. Node repeats this in a worker using the same compiled
module. Slot lookup by handle is constant time after root lookup; insertion
currently scans for a vacant slot. These are ownership checks, not throughput
or browser-default qualification.
