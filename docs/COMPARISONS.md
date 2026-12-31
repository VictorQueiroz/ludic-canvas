# Comparing matched browser runs

Use the [reference acquisition](PERFORMANCE.md). The owner
[approved](https://github.com/VictorQueiroz/ludic-canvas/issues/104#issuecomment-8237754719)
the [thresholds and comparison rules](https://github.com/VictorQueiroz/ludic-canvas/issues/104#issuecomment-8236057737)
before candidate evaluation. No result changes a default automatically.

## Approved limits

On the measured 60 Hz Radeon 680M profile, CPU-call p95 limits in ms are
3.7 static HUD, 2.4 telemetry, 10.3 inventory and 3.9 responsive layout.
For low-end Android (60 Hz) and high-refresh (120 Hz) first collect five
matched control blocks per target, then use 110% of the highest workload
control p95 rounded up to 0.1 ms. Interval p95 must not exceed 17.7 ms
at 60 Hz or 9.4 ms at 120 Hz. A control missing cadence is inconclusive.

Run five paired blocks of 20 warmup and 120 measured frames and five
lifecycle probes per run. Require a median paired improvement of at least
10%, with at least four blocks meeting that gain. Require no guardrail
breach: cold startup, input-to-CPU-return p95 and peak root-owned bytes
each at most 110% of control; no resource growth after teardown; at most
100 KiB extra compressed mandatory JS and Wasm. Permit one mutation batch
per affected root per commit, at most one graphics batch per produced
frame, and no new per-node calls. For bridge-heavy workloads require
at least 25% fewer crossings without increasing transferred bytes.

A breach of the same ceiling in four or more blocks is a regression.
A control p95 range above 15% of its median is noisy. Repeat an
inconclusive comparison once, then retain TypeScript if unresolved.

## Block design

In each block run these four cells, rotating their order between blocks:

| Runtime      | Main thread | Dedicated worker |
| ------------ | ----------- | ---------------- |
| TypeScript   | A           | B                |
| C++23 / Wasm | C           | D                |

Use the actual execution cell, not the requested one. A worker fallback is
not B or D. A threaded Wasm build is a different experiment. Pin the trace,
workload and schema versions, order, browser, device, backend, isolation, DPR,
dimensions, cache conditions, sample and warmup counts. Keep the raw files,
checksums, build revisions and fallback reasons. Do not replace a failed run
with a silent retry. Record invalid runs separately.

For each lower-is-better measurement, report C−A and D−B for runtime, B−A
and D−C for scheduling. The interaction is (D−B)−(C−A) in the original
units, computed within each block. A missing cell invalidates contrasts
using it. D−A alone cannot identify which change helped.

## Evidence and decision

1. Establish parity first, including input and accessibility, root isolation,
   rejection, recovery and teardown. Stop on a correctness failure.
2. Choose a primary metric, sample count, required consistent blocks, maximum
   control spread, minimum gain and named ceilings in advance. Gather fresh
   unprofiled controls on each target, including low-end and high-refresh
   devices. Never apply desktop numbers to mobile emulation.
3. Preserve frame IDs and clock domains. Report CPU call p95, interval p95,
   startup, input delay, peak root-owned bytes, bytes and calls crossing each
   boundary in both directions, and shipped compressed bytes separately.
   Keep optional payloads separate. Root initialization is not cold startup;
   neither GPU completion nor CPU return proves presentation.
4. For each single-factor pair, supply one observation per cell and block to
   [compare](../tools/qualification/contrast.ts). The configuration key must
   identify the matched settings above. Use like units throughout. For
   relative guardrails, supply the candidate/control ratio and its ceiling;
   a zero control requires a separate absolute zero ceiling, not division.
   Missing metrics are unavailable, not zero. The classifier does not infer
   missing measurements, validate hardware or establish correctness.
5. A noisy control, missing pair, incompatible path, inconsistent breach or
   insufficient gain is inconclusive. Keep the reference unless all required
   contrasts and guardrails support adoption. Only a consistent regression
   warrants a separate diagnostic profile. Keep it out of comparison inputs.

Run `npx vitest run tests/contrast.test.ts` to check the decision logic
without measuring a candidate.
