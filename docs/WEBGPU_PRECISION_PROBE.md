# WebGPU color precision probe

Run tests/browser/webgpu-precision.spec.ts with one desktop Chromium worker and
LUDIC_GPU_PROBE=software or hardware. Hardware runs used headed Google Chrome
159.0.8154.112 with the AMD Vulkan driver selected via VK_DRIVER_FILES. Each
block alternated order: full first for even indices, preferred first for odd.
A 360 × 100 scene includes clipped shapes, text and a live image invalidated
before each call. Three draws per acquired frame. Twenty warmups then 120
requestAnimationFrame-paced CPU frame calls, no profiling. Compare the
composited canvas screenshot after each run.

| Adapter and acquisition | Full p95 ms by block      | Preferred p95 ms by block | Maximum channel delta |
| ----------------------- | ------------------------- | ------------------------- | --------------------- |
| AMD RDNA 2, hardware    | 1.8, 9.8, 9.4, 10.8, 9.1  | 8.1, 9.0, 13.8, 8.1, 11.3 | 0                     |
| AMD RDNA 2, repeat      | 1.8, 1.7, 11.2, 2.0, 13.4 | 1.7, 15.4, 3.4, 11.6, 1.5 | 0                     |
| SwiftShader, software   | 10.1, 10.2, 9.4, 9.8, 9.9 | 9.5, 10.2, 9.8, 9.7, 9.4  | 0                     |

AMD exposed shader-f16; the software adapter did not, so both software
paths used full precision. All comparisons had zero changed channel bytes.
The control spread exceeded the approved 15% limit twice. **Inconclusive:**
retain existing selection; no throughput or presentation claim. This is not
the four-cell runtime qualification.

Excluded startup attempts: an initial static scene produced zero draws;
adding live updates still produced zero on NVIDIA Lovelace, where the Vulkan
retry reported device loss. Without Vulkan the requested hardware probe
returned SwiftShader and was rejected. Neither attempt qualifies NVIDIA.
The suite checks device loss and recreation separately in webgpu.spec.ts;
webgpu-probe.test.ts injects pipeline rejection before destination acquisition.
