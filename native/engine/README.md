# Engine contract

From a clean Linux x86-64 checkout run `bash native/engine/check.sh`.
On macOS the same script runs only the native Release and sanitized contracts.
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

## Compatibility and failure behavior

| ABI   | Required mask                                                                | Result                          |
| ----- | ---------------------------------------------------------------------------- | ------------------------------- |
| 1     | any subset of 1 (probe), 4 (mutations), 8 (read), 16 (layout), 32 (geometry) | Explicit root, native or wasm32 |
| 1     | any other bit                                                                | Unsupported, no root            |
| Other | any                                                                          | Unsupported, no root            |

The adapter returns undefined on unsupported initialization so the caller
can keep using TypeScript. After opening, never retry a submission on a
different runtime: failures are reported to the caller. No UI code selects
the probe as its renderer.

The C entry points in abi.h use no C++ layouts or exceptions. Open returns
zero on failure. Reserve a nonzero byte capacity, write a four-byte
little-endian unsigned probe and submit its exact length. Reserve and
result return null on failure. Submit and close return 0 on success,
1 for an invalid root, or 2 for an invalid submission size. The probe
returns the same four bytes in place; the result pointer aliases scratch
and is meaningful only after successful submission. Never share it across
roots. The adapter reads synchronously into a scalar before calling the
receiver. There are no retained JS callbacks or per-node imports.

## Mutation records v1

Run `node tools/engine/generate.ts` at the checkout root after editing
`tools/engine/schema.ts`. The engine check regenerates in memory and fails
on drift. Never reuse tags. A new required record or incompatible layout
requires a version bump. All v1 records are required.

All integers are unsigned little-endian 32-bit values unless noted. A batch
starts with version, total byte count and record count. Every record has
its own inclusive byte count, kind, node ID, key, value and then exactly the
specified payload. Records have no padding. IDs are stable nonzero tokens
scoped to the receiving root, not pointers or indexes into JS objects.

| Kind     | Key                 | Value and payload                                                                            |
| -------- | ------------------- | -------------------------------------------------------------------------------------------- |
| Create   | Host tag            | Zero; detached until insertion                                                               |
| Insert   | Parent (0 for root) | Before sibling (0 for append); also moves an existing node                                   |
| Update   | Nonzero field       | Clear: no payload; String: UTF-16LE; Number: finite binary64 LE; Boolean: single byte 0 or 1 |
| Text     | Zero                | String tag and UTF-16LE payload                                                              |
| Remove   | Zero                | Zero; removes subtree                                                                        |
| Resource | Nonzero field       | Opaque external token (0 clears); resource resolution stays with the host                    |

No record means unchanged; empty text is a present zero-length string,
not a clear. UTF-16 preserves JavaScript code units including unpaired
surrogates. Numeric and resource fields share one namespace per node.
The consumer checks framing, tags, payloads, parentage and sibling references
in order. It stages a private copy and swaps only after the entire batch
validates. This reference model favors rollback simplicity over performance:
linear searches and copying the live model are not a proposed production
fast path. Field views expire on successful application or destruction.

The Wasm test compares every byte of independent C++ and TypeScript writers,
then reads each other's records. The native contract also checks malformed
lengths, unknown versions and kinds, rollback, reordering, deletion and
omitted versus cleared fields. The fixture exports are test-only.

## React commit mirror

The opt-in internal RuntimeContext.commits observes resetAfterCommit.
It scans the committed tree, emits only changed scalar fields, text,
visibility and structural operations, then immediately calls lc_commit.
A rejection (status 3 for invalid records) disables the mirror. TypeScript
retains handlers, refs, complex paint objects, animations and resources;
the mirror is not a replacement renderer. The scan and transactional
copy are reference costs, not a recommended large-tree implementation.

After the engine check, run:

```sh
LUDIC_ENGINE_WASM=build/engine-wasm/engine-contract.wasm \
  npx playwright test --project=chromium commit-bridge.spec.ts
```

Without that environment variable the browser test covers only the writer.
The three synchronous commits send 208, 80 and 80 bytes before any frame,
then 32 bytes at unmount. One reserve call on first use (or capacity growth)
returns a four-byte offset; each commit returns a four-byte status. No
reverse callback, per-node crossing, paint request or sibling submission.
Opening and closing each root are separate lifecycle calls.

## Synchronous reads and delivery

After resetAfterCommit the matching engine root can read the accepted model
without a React flush, frame or callback. Pass one array of generated Request
pairs (node ID, field key) to lc_read. Key zero selects text. Results are a
Batch of present records in request order. The pointer follows the request
array in scratch; null indicates failure. Copy before reentry, including
growth from another root. IDs and copied bytes are not live subscriptions.
Never delay a read across a replacement commit or reuse a disposed adapter.

The browser probe checks two labels and one width immediately after each
commit against the committed host nodes. This adds one explicit read per
commit, 24 input bytes and 88/88/60 result bytes, plus a four-byte offset
per call. Clearing width removes its record. No engine-initiated JS calls.
These are **model** reads, not geometry; measuring still requires the
root's layout pass. Do not request these records during ordinary rendering.

- Layout readback groups changed nodes after scroll settlement. Dispatch
  on the root scheduler in a microtask. Skip destroyed/retired nodes; report
  handler errors through onError and keep processing the group. State changes
  commit separately, not recursively through the engine. The callback test
  records layout 10, a thrown handler, then the final sibling. A second
  group for width 20 is discarded on teardown.
- Focus remains with the root input service and its platform editor. Do not
  send DOM references or handler closures. Focus changes need no engine
  acknowledgment while the platform owns input.
- The image provider ticks at frame start. Its revision invalidates retained
  paint; completion never enters the engine as a JS callback. Release the
  provider on root destruction. Future native completions must match the
  requesting root generation and resource token before dispatch.

## Root-owned layout candidate

Both targets compile Yoga v3.2.1 from the same verified GitHub API archive.
The SDK still produces an import-free reactor: the browser build suppresses
the default Yoga stdio logger and traps on fatal library errors. No files,
shared memory, clock services or per-leaf JS imports are needed.

A scene owns its Yoga config, viewport and children. Node zero is the
synthetic viewport. Use logical dimensions and the reference layout scale
(normally DPR). Yoga rounds to its point grid; zero disables rounding.
The contract covers a wrapping row, percentage widths, absolute quarter
points on a 2x grid, display changes, reparenting and measured subtree
removal. Native metrics providers are borrowed for one solve. In Wasm,
supply measuredWidth and measuredHeight for fixed-metric text. Missing
metrics fail layout rather than silently assigning a zero box. Dynamic
wrapping still requires a width-aware provider; do not enable this path
for arbitrary application text.

Use the browser command above for a CPU call smoke comparison against
assets/layout.wasm. It alternates viewport widths 100 times after 20
warmups on 34 nodes, then adds and removes one measured leaf (35 → 34).
On installed Chrome 159 desktop, rebuilding the tree on every solve took
25.9 ms vs 6.8 ms reference total. Reusing it across viewport changes
took 6.4 ms vs 13.6 ms in a second run. Reference variance alone rules
out a performance conclusion. Neither sample includes visible presentation
or qualifies a default change. The reference implementation still rebuilds
on model changes and scans siblings; large-tree invalidation is separate.

## Changed geometry

Call lc_geometry once for the requested viewport (root, width, height,
scale, force; 20 scalar input bytes and a four-byte returned pointer).
The adapter copies the borrowed output before another operation. A
16-byte Geometry header precedes 32-byte Box records in ascending node
ID order. Positions are parent-local, in logical points after Yoga's
pixel-grid rounding. ID zero is the viewport. Replace a row by ID and
generation, delete tombstones, and use force to reconstruct after loss.
Full responses include every live row. Keep scrolling and presentation
transforms separate from layout.

Structural and metric commits dirty layout; other scalar changes reuse
the existing tree. The native comparison keeps every changed box, without
consumer filtering. Stable queries bypass Yoga and comparison. Dirty
queries still rebuild the reference tree on layout mutations and sort a
snapshot; the byte savings do not establish an end-to-end speedup.

On the 512-child fixture, the initial 81,932-byte commit yielded 513
boxes in 16,432 bytes. A stable query and a 40-byte opacity update each
returned just the header without another pass. A 40-byte width edit
returned 48 bytes. Reparent, remove, ID reuse and metric edits each
returned one changed row; subtree removal returned two. Each incremental
state is compared to a forced solve on a second root. Run the engine and
browser commands above, plus tests/portable-focus.test.tsx for scroll-only
pointer and focus geometry on the existing portable runtime.

## Virtual window settlement

The optional layout backend capability commitMirror lets a portable root
publish commits during settlement. Keep the existing TypeScript subscription
loop as the only owner of command publication. It bounds both feedback and
layout; the mirror must not issue another paint to finish a jump.

The browser probe renders 2,000 keyed items. Its initial, distant focus,
anchor insertion, subscriber redirect, shrink and empty frames took
2/1/1/2/1/1 portable layout passes respectively, with offsets
0/29920/29940/400/0/0. Focus stayed with key 1500 during insertion.
The probe queries shadow geometry after each requesting frame. Visibility
and focus use the portable renderer, not a native renderer. See also
tests/scroll-settlement.test.tsx for exhaustion and next-frame recovery.

## Retained visual packets

RangeWriter accepts a successful portable recording, expanding local V2
layer references before transport. Call record around the entire paint,
not inside a renderer end hook. The caller owns the root ID, the resource
token table and an epoch for font, theme, texture or device resets. Tokens
are unique and must not be rebound while leased. Ordered motion sidecars
are rejected, not made replaceable. This adapter is not the default.

One packet contains a generated Draw header, resource tokens and ordered
Range records. Each run is a literal span of portable 24-float commands
or a same-position reference into the acknowledged full stream. Compare
the exact parent-relative commands, including clip state. The comparison
is linear; it does not reuse shifted ranges or remap changed texture
slots. Root, epoch, dimensions and texture identity must match. A new
pending packet replaces its predecessor, never the accepted base.
Acknowledge only after successful synchronous acceptance. On rejection
call recover and provide a full repaint including complete layers.
Acknowledgment permits reuse; it does not prove display.

The three-panel Chrome WebGL fixture sends 460 bytes then 196 (three
runs, one changed panel), one call each. At 384 command bytes per full
recording, the writer keeps at most two transport frames plus local
V2 decode history; the reader keeps one accepted frame. The seeded
32-frame scrolling test walked 132 vs 512 nodes, sending 12,284 bytes
vs 52,224 raw command bytes. These are fixture costs, not timing gates.

### Root-local upload pressure

RecordingSurface is an opt-in synchronous consumer. Each root supplies its byte
limit, source revisions (including live image, mask and atlas changes), and an
epoch for resize/device replacement. Only uploaded replicas are owned. Changed
revisions acquire fresh tokens; least recently used nonparticipants are evicted
first. Oversized frames use borrowed originals for a complete uncached repaint.
After invalidation submit complete layers, not references to a lost recording.

The resource probe in range-pixels.spec.ts compared replay with uncached
resources in installed Chrome (desktop and mobile emulation): 32 bytes peak,
71 uploads and evictions, 70 repaints, one oversized fallback, zero bytes after
teardown. These are synthetic leases and injected loss, not GPU memory readings
or qualification of physical device recovery.

### Motion reference

CMake runs motion-vectors.ts against the TypeScript evaluator at build time.
The same fixture is compiled into the native and Wasm contract executables,
not the engine library. Twelve tracks cover fractional origins, forward and
reverse steps, keyframes, zero duration, additive timing, decay and interrupted
springs in all damping regimes. Samples straddle edges by 0.0000001 ms.
Settlement and final values/zero velocities must match exactly. For the length
and normalized channels respectively, absolute position errors are limited to
1e-8 and 1e-10, velocity errors to 1e-6 and 1e-8 units/s. Finite duration
error must be below 1e-8 ms. These are numerical comparison tolerances, not
the motion's displacement thresholds (0.01 and 0.001 respectively).

Only call the internal sampler with validated equal-size component vectors.
The caller supplies the original clock and origin in milliseconds. No frames
or callbacks cross the runtime boundary here. This tests parity, not speed.

### Channel probe

The root owns scalar property channels keyed by node, generation and property.
Changes are processed in commit order, including repeated writes before paint.
An active spring hands both value and velocity to its replacement. The C++
contract also checks keyframes, live instant motion, cancellation, stale nodes,
sibling isolation and deriving a value/velocity from a scroll sample.

Capability 64 exposes a deliberately narrow default spring, snap and standalone
stop experiment. Other specs and mixed transitions still use the local evaluator.
lc_motion returns 0 for rejection, 1 for no events or a borrowed lifecycle batch
until scratch reuse. The manual probe drives the clock explicitly, not from a
real compositor: 40 intermediate calls produce no event bytes. Getters do not
invoke the engine. Four lifecycle records in three batches cost 148 bytes total;
the promise trace does not establish presentation or zero frame calls.

### Timeline candidate

Keep resolveTimeline and keyed React presence in TypeScript. They know the
labels, group placement, accepted exit layers, focus and resource lifetimes.
The native Timeline accepts a finite, resolved scalar schedule for a model;
it is not a second React tree or a public backend. Stable start order makes
the last declaration win ties. Explicit starts remain authoritative. An
implicit handoff captures the predecessor at the interruption, so reverse and
seek do not depend on which frames happened to be sampled. A stale generation
cannot present against a remounted node. Cancel releases the schedule.

Run timeline-contract.cpp via check.sh for sparse sampling, pause at an
endpoint, labels, reversal, cancellation and stale generation. Separately run
Vitest on motion/timeline, host-timelines, layout-move, presence and
row-transitions for the TypeScript controls and keyed interaction rules.
No native ownership of detached React effects is implied. Unbounded schedules
and vector tracks stay local.

### Snapshot backpressure

SnapshotMailbox accepts complete visual layers, an immutable resource lease
and optional independent ordered bytes in one offer. Its caller chooses the
ordered byte limit. On backpressure the caller retains ownership and retries
the same transaction; no frames are scheduled here. One pending visual can
replace another. Only dispatch encodes ranges, after the previous flight has
been acknowledged as reusable (not necessarily displayed). Reject only an
atomic batch that has applied nothing. This forces a full repaint with ordered
records replayed before newer ones. Stop the consumer before closing the queue.

The stalled consumer in range-pixels.spec.ts (seed 88, installed Chrome)
delivered 1,024 ordered records despite 933 visual replacements and 21
rejections. Peak ownership was three leases (base, active, pending) plus
at most 32 ordered bytes. This bounds count, not arbitrary input frame size.

### Flat browser replay

FlatReplay feeds validated version 1 runs to the existing renderer. The
surface must invalidate reader and writer on context loss, then recreate
fonts and textures before a full repaint. Do not send layered frames,
native text runs or animation sidecars here. Keep the ordinary paint path
for those and for shared-context state setup and restoration.

In the range-pixels.spec.ts Chrome 159 probe, WebGL 1 with and without
optional vertex arrays and instancing, and WebGL 2, matched every RGBA byte
before and after WEBGL_lose_context restoration. The fixture used a
synthetic atlas and a changing RGBA image. One draw, 660 packet bytes on
first paint, 204 on update. Three texture writes at startup then one per
update. Desktop WebGL 1 without extensions took 1.4 ms for the first
encode/submit and 0.3 ms on the next draw (readback excluded); software
GPU, not a budget comparison. Use webgl.spec.ts separately for shared
state and instanced versus indexed rectangle parity.

### Optional package reactor

The engine-reactor target links only reachable shipping objects from the
library, never the contract or its fixtures. Rebuild with the pinned WASI SDK
above; after intentionally changing runtime code copy build/engine-wasm/engine.wasm
to assets/engine.wasm and review the binary delta. CI compares the bytes. This
is distinct from the existing Yoga layout module. The first packaged build
is 205,627 bytes (SHA-256 78083ebe4d65eee85fc55fc808ffb033b4a16a9db96a6aacb3faae4879b613ca).
The executable has no imports, shared memory or test export.

Prepare one module per thread from a trusted, matching installation. Reuse
the returned factory across roots. A different compiled module cannot silently
reuse the first instance. Pass no loader to opt out. A failed load or ABI
check returns the TypeScript mode with a reason. Each mirror must be attached
to its own layout before creating a portable root, then disposed after the UI.
This opt-in duplicates commit work for comparison; it does **not** switch the
renderer, replace the authoritative layout or qualify a production migration.

### Differential replay

Run npm run test:package. The independent consumer loads its installed
engine.wasm in a new process. Its layout and motion checks write the original
module, hash, expected/actual values, fixture ID, revision and command to
build/differential. From that revision, replay with the recorded command.
Append --inject-mismatch to change one sparse count; the same assertion must
exit nonzero. A native word pin independently fixes the v1 mutation bytes;
test reactors also check cross-language writes and version rejection.

The browser matrix uses the distribution asset by default. The installed
consumer separately checks bundling, opt-out and teardown. Coverage for
recording, input and platform semantics lives in their browser suites, not
in the standalone Wasm layout probe. Inspect browser traces and skips there.
These are deterministic gates, not timing budgets or a hardware baseline.

### Visible input coordinates

Only publish the layer map of the frame actually shown. Range decoding yields
complete commands, including reused layers. For already-sampled frames,
presentedLayers composes CSS matrices at presentation, with the same DPR as
paint. A pending packet, transport acknowledgement or unsampled motion target
is not presentation. Keep the old map while replacing queued frames. On loss
publish an empty map so capture cancels instead of falling through to layout.

The root pointer router owns reverse paint order, modal exclusion, ancestor
clips in each local space, and cancellation at the last valid local point.
Wheel routing uses the same map. Host coordinates, cursor and capture APIs stay
in the adapter. The differential probe exercises the range consumer locally,
not cross-thread presentation timing or a new native event dispatcher.

### Scroll ownership

Hit the frontmost eligible region in the visible scene. A native vertical
region owns the gesture and momentum; a horizontal policy can claim the
other axis. Nested or obstructed regions that cannot delegate stay on the
canvas. Do not feed one gesture into both paths. The root updates extents
before applying reveal/anchor requests, samples the host offset, clamps the
logical position, and exposes elastic excess only to paint. The driver is
the mount token: a write from a detached driver must not reach a remount,
even when the semantic ID is unchanged. A focus request superseded before
settlement resolves false. No new per-frame host handshake is needed.

### Native accessibility updates

Rebuild the experimental host and JS together. The surface owns its semantic
tree. The first batch starts with SemanticReset. Insert assigns a final flat
index (not a parent), Update carries one generated scalar slot, and Remove
retires an identity. Parent is a separate field. Text is length-delimited
UTF-16; edit callbacks, composition and accessibility elements stay with the
adapter. Unchanged fields do not cross the bridge. Failed sends, host edit
invalidation and reentrant editor events force a fresh tree.

The macOS adapter applies a batch before reconciling platform objects. That
last reconciliation still walks the tree. This is not an incremental AppKit
layout claim. Run the host test on macOS and separately verify VoiceOver
focus, announcements and IME composition; Chrome and a Linux decoder check
cannot establish those outcomes.
