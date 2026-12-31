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
