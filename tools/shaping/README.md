# Optional shaping experiment

Only the browser probe calls createShaper. The package entry points still use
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
