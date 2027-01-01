# Optional shaping experiment

Import createShaper from ludic-canvas/shaping explicitly. The default entries use
offline atlases; no new runtime dependency or automatic font download. The probe
uses the template Interface.ttf (109,428 bytes, OFL) and harfbuzzjs 1.6.4
(444,394-byte Wasm, plus JS). Retain the font, binding (MIT) and upstream
HarfBuzz notices in any future redistribution.

Run tests/browser/shaping.spec.ts for cold loading, warm corpus and Yoga reuse.
For an independent comparison from the repository root:

```sh
clang++ -std=c++23 tools/shaping/native.cpp $(pkg-config --libs --cflags harfbuzz) -o /tmp/native-shaping
node tools/shaping/compare.ts /tmp/native-shaping
```

Eleven lines matched native HarfBuzz 15.2.0 on glyph IDs, clusters and advances.
One desktop Chrome 159 observation: 47.3 ms initialization, 0.6 ms first corpus,
0.2 ms median warm, 327,680 bytes linear memory before and after (not total
memory), one measure callback over two layouts. This is not a speed comparison
or qualification. The experiment covers one horizontal LTR face, cluster
wrapping and single-line ranges, not fallback, bidi, rasterization or complete
editing. Missing glyphs may agree on both sides. Keep the atlas default.

Install the matching optional peer (harfbuzzjs 1.6.4) in the consuming
project. Supply your own licensed font as ArrayBuffer. The root and core
entries do not import this subpath. The browser consumer test builds without
the peer first and checks emitted assets separately from network activity.
An explicit dynamic import in the second build emits a 444,394-byte module
and the example 109,428-byte font but requests neither before use. Handle
missing assets and unsupported styles at the call site and keep the atlas
path available. This experimental API is not an automatic text renderer.

## Matched Chrome layout probe

Run the matched test in `tests/browser/shaping.spec.ts` with the chromium
project. For costs, start `npm run test:browser:serve` separately and run
`node tests/benchmarks/shaping.ts` with Chrome installed. Read the timestamped
JSON in `build/benchmarks/`. Use a clean checkout for attributable results.

Both paths measure and wrap Barlow `AV😀` at 20 and 40 px with a one-em
limit. Compare clusters and UTF-16 geometry, not pixels. Atlas metrics
use a question mark; shaping returns glyph zero. No texture or rasterizer
is loaded. Each fresh page records module and asset load, first pair of
layouts, then warm batches of repeated pairs (atlas cache enabled).
Browser and Vite processes stay warm. Resource Timing transfer sizes
include development modules. CDP heap samples are not process memory,
GPU memory or evidence of reclamation.

Chrome 159 on an Apple M3, two fresh pages per path
([raw results](../../docs/qualification/shaping-macos-chrome.json)):

|                             |        Atlas |      Shaping |
| --------------------------- | -----------: | -----------: |
| Development transfer        |       159 KB |       920 KB |
| Load, first and second page |    19 / 5 ms |   42 / 16 ms |
| First pair of layouts       | 1.9 / 0.7 ms | 2.3 / 2.1 ms |
| Warm pair of layouts        |   2.0–2.5 µs |         9 µs |
| Script heap growth          |       660 KB |       614 KB |
| Array buffers after load    |       158 KB |       475 KB |

The atlas caches its layouts here. Loading depends on which page came first, so
compare the order of magnitude only. Nothing here favors a new default.
