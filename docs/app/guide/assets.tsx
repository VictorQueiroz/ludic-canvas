import { Code } from '../code.tsx';

export function Assets() {
  return (
    <>
      <Code>{`const ui = await createUI({
  canvas,
  assets: {
    portrait: { url: '/images/pilot.webp' },
    emblem: { url: '/images/emblem.svg', kind: 'vector', width: 128, height: 128 },
  },
  fonts: [
    { name: 'interface', atlas: '/fonts/interface.png', metrics: '/fonts/interface.json' },
  ],
});
await ui.preloadImages(['portrait', 'emblem']);`}</Code>
      <p>
        Omit <code>assets</code> to use image URLs directly. Alternatively pass a resolver function that maps an
        identifier to image metadata. Unknown catalog identifiers render no image; explicit preloading rejects unknown
        identifiers. Failed requests call <code>onError</code> and cause preloads to reject. Clear failed or changed
        entries with <code>invalidateImages(ids)</code> before retrying or loading replacement content. Fetches and
        decoded uploads are root-owned and disposed when it is destroyed.
      </p>
      <p>
        Vector cache dimensions are rounded for reuse. <code>contain</code> and <code>cover</code> fit the decoded SVG's
        intrinsic dimensions independently of those physical raster buckets; <code>fill</code> stretches into the
        destination. Give SVGs explicit intrinsic dimensions for predictable fitting. Asset <code>width</code>/
        <code>height</code> remain rasterization hints.
      </p>

      <p>For a changing diagram, keep one image identifier and replace its resolver URL before invalidating it:</p>
      <Code title="Replace a vector resource">{`let diagramUrl = initialSvgUrl;
const ui = await createUI({
  canvas,
  assets: (id) => id === 'diagram'
    ? { url: diagramUrl, kind: 'vector' }
    : undefined,
});
ui.render(<Image src="diagram" style={{ width: 320, height: 160, fit: 'contain' }} />);

function replaceDiagram(nextSvgUrl: string) {
  diagramUrl = nextSvgUrl;
  ui.invalidateImages(['diagram']);
  // The application's next frames load and paint the replacement.
}`}</Code>

      <p>
        Invalidation aborts old loads and releases cached textures for that identifier. Replacement is asynchronous and
        can briefly leave the image empty; it deletes/reuploads textures rather than mutating a GPU texture in place.
        Applications own and revoke any object URLs they create. Use ordinary primitives for continuously animated
        values and keep the existing application frame loop.
      </p>

      <h3>Procedural stroke masks</h3>
      <p>
        Use <code>rasterizeStrokeMask</code> for round polylines and cubic curves. It returns white, straight RGBA
        pixels. Tint the result with <code>Image</code> instead of rasterizing a new mask for every color. On portable
        roots with pixel support, upload the bytes with <code>createImage</code>. In a browser, write them to a live
        canvas at its actual pixel dimensions:
      </p>
      <Code title="Generate a check mark">{`function Mark() {
  const src = useLiveImage(24, 24, (ctx) => {
    const { width, height } = ctx.canvas;
    const bytes = rasterizeStrokeMask({
      width: 24, height: 24,
      strokes: [{ width: 2, points: [[4, 12], [10, 18], [20, 6]] }],
    }, width, height);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(bytes), width, height), 0, 0);
  }, []);
  return src ? <Image src={src} style={{ width: 24, height: 24, tint: '#38bdf8' }} /> : null;
}`}</Code>

      <h3>Live canvas images</h3>
      <p>
        For a browser chart that changes often, draw into a root-owned texture instead of replacing a URL. Pass positive
        logical dimensions, include every changing drawing input in the dependency list and keep its length constant.
        The default pixel ratio cap is two.
      </p>

      <Code title="Draw a meter">{`function Meter({ fraction }: { fraction: number }) {
  const src = useLiveImage(120, 12, (ctx, width, height) => {
    ctx.fillStyle = '#287ac2';
    ctx.fillRect(0, 0, width * fraction, height);
  }, [fraction]);
  return src ? <Image src={src} style={{ width: 120, height: 12 }} /> : null;
}`}</Code>

      <p>
        Import <code>useLiveImage</code> and <code>Image</code> from <code>ludic-canvas</code>. The hook releases the
        texture on unmount. For an existing canvas use <code>ui.createLiveImage?.(canvas)</code>, render its{' '}
        <code>id</code>, call <code>update()</code> after drawing and <code>dispose()</code> when finished. Live
        textures remain resident until invalidated or disposed.
      </p>

      <h3>System font fallback for a missing paragraph</h3>

      <p>
        Keep using Text for paragraphs covered by your font chain. Check your atlas metrics for missing codepoints or
        collect <code>onFontDiagnostic</code> reports. Diagnostics are asynchronous and deduplicated: match the reported
        codepoint and font chain against your own content rather than assuming one event per label. When a paragraph
        needs another face, import <code>createSystemTextMask</code> from <code>ludic-canvas</code> and rasterize only
        that paragraph.
      </p>

      <Code title="Tint a browser system font mask">{`const mask = createSystemTextMask(paragraph, {
  width: 260, fontSize: 18, maxLines: 3, pixelRatio: devicePixelRatio,
});
const image = ui.createLiveImage!(mask.canvas);
ui.render(
  <Image src={image.id} style={{
    width: mask.width, height: mask.height, fit: 'fill', tint: '#287ac2',
  }} />,
);
// After removing the image, call image.dispose().`}</Code>

      <p>
        The logical height is the ceiling of <code>maxLines × lineHeight</code>. The backing canvas scales down to at
        most 1024 pixels per edge. Explicit newlines count, including blank lines. Text wraps between graphemes, fitting
        an oversized cluster on its own line. Check <code>mask.truncated</code> for omitted lines. Each call creates a
        fresh canvas; reuse it across frames and recreate it when the content, size or font environment changes.
      </p>

      <p>
        This is a browser-only bitmap, not selectable text. It needs Canvas 2D and <code>Intl.Segmenter</code>.
        Installed glyph coverage and metrics vary, and even color emoji use the same tint. Provide an accessible text
        equivalent separately. The helper neither changes default Text rendering nor registers or caches any texture.
      </p>
      <p>
        Browser-rendered Text supports selection and plain-text copying. Try the{' '}
        <a href="/selection/">text selection examples</a>. Use inherited <code>userSelect</code> policies to opt out or
        select a reference atomically; native fields retain their own editing selection.
      </p>
      <p>
        Pass <code>textSelection: false</code> to disable canvas selection for a root, or customize the highlight and
        handles with <code>{"textSelection: { color: '#295cc0', handleColor: '#77e0ca', platform: 'android' }"}</code>.
        By default the root uses iOS or Android colors and touch controls on those devices, including iPads requesting
        desktop pages. Set <code>platform</code> to <code>desktop</code> to keep the desktop palette. Explicit colors
        take precedence. Presentation settings do not change browser word boundaries. After painting,{' '}
        <code>root.selection?.selectAll()</code> selects the eligible text in view. Read it with{' '}
        <code>root.selection?.text()</code>, request <code>root.selection?.copy()</code> in a user gesture or dismiss it
        with <code>root.selection?.clear()</code>.
      </p>
      <h3>Kerning and explicit font fallback</h3>
      <p>
        Register one to four MSDF/MTSDF faces. The first is the default. Set <code>fontFamily</code> to a registered
        name or an ordered array of one to four unique registered names. Each codepoint uses the first face containing
        it; system fonts are never consulted. Every atlas must include space and question mark. A codepoint absent from
        the complete chain renders as <code>?</code> from its primary face.
      </p>
      <Code title="Explicit font coverage">{`const ui = await createUI({
  canvas,
  fonts: [
    { name: 'interface', atlas: '/fonts/interface.png', metrics: '/fonts/interface.json' },
    { name: 'symbols', atlas: '/fonts/symbols.png', metrics: '/fonts/symbols.json' },
  ],
  onFontDiagnostic: (diagnostic) => console.warn(diagnostic.message),
});
ui.render(
  <Text style={{ fontFamily: ['interface', 'symbols'], fontSize: 24 }}>
    Café — Ready
  </Text>,
);`}</Code>
      <p>
        Measurement, wrapping, alignment, ellipsis and drawing use the same selected glyph and face. Fallback faces
        share a baseline, and their metrics may enlarge a line. Atlas pair adjustments apply between adjacent glyphs
        from the same face, including across emphasis markers; line and face boundaries reset pair context. Set{' '}
        <code>fontKerning: 'none'</code> for unkerned spacing. Trailing spaces are excluded from line width.
      </p>
      <p>
        The optional atlas <code>kerning</code> array uses <code>{'{ unicode1, unicode2, advance }'}</code> records.
        Advance is an additive pair adjustment in the same <code>metrics.emSize</code> units as glyph advances. Existing
        JSON without pairs stays supported. The CLI extracts legacy FreeType <code>kern</code> pairs; a GPOS-only font
        can export zero pairs. Rebuild old generated atlases to acquire available pairs.
      </p>
      <p>
        <code>onFontDiagnostic</code> is opt-in and runs in a microtask after synchronous layout. It reports the missing
        codepoint, ordered font names, replacement and a suggested charset/fallback fix; it does not include the
        original string. Reports are deduplicated per codepoint/ordered chain and capped at 1024 per root lifetime.
        Throwing callbacks go to <code>onError</code>. Add missing characters to the CLI charset/characters
        configuration and regenerate.
      </p>
      <h3>Styled spans in one Text</h3>
      <p>
        Give <code>Text</code> a <code>spans</code> array to restyle ranges of its children. Every span shares the
        paragraph's line breaking, baseline and selection.
      </p>
      <Code title="Inline code and emphasis">{`const message = 'Run npm test before you publish.';
<Text
  spans={[
    { start: 4, end: 12, style: { fontFamily: 'mono', background: '#1d2420', paddingX: 5, borderRadius: 4 } },
    { start: 24, end: 31, style: { color: '#c6f486', textDecoration: 'underline' } },
  ]}
  style={{ textWrap: 'normal' }}
>
  {message}
</Text>;`}</Code>
      <p>
        <code>start</code> and <code>end</code> are UTF-16 indexes in the children, before capitals or rich markers are
        applied; <code>end</code> is exclusive. Spans can nest or overlap. A later span wins for each property it sets,
        and anything left out comes from the spans under it, then from the Text. A span can change color, face, size,
        letter spacing, weight, decoration and background. A larger span makes its line taller; set its{' '}
        <code>lineHeight</code> to 0 to keep the line as it is. <code>paddingX</code> adds room at the two ends of the
        span, not where it wraps. Changing only colors or decoration does not lay the text out again. Native spans
        require text and draw version 2. Older hosts report an error.
      </p>
      <h3>Atlas wrapping</h3>

      <p>
        Leave <code>textWrap</code> unset for the default word and codepoint breaks. On atlas Text, set{' '}
        <code>{"style={{ textWrap: 'normal' }}"}</code> to prefer spaces, dashes, hyphens inside words and East Asian
        boundaries while avoiding opening punctuation at the end of a line and closing punctuation at the start where
        possible. Long words still break to fit. Choose <code>'anywhere'</code> for dense labels or <code>'none'</code>{' '}
        to break only at explicit newlines. Unwrapped text can overflow; for a single fitted label set{' '}
        <code>maxLines: 1</code> and <code>textOverflow: 'ellipsis'</code>. Native text and editors keep their own
        policies.
      </p>

      <p>
        All three modes hide zero-width spaces and soft hyphens. The first two can break there, showing a hyphen at a
        taken soft break only if a glyph fits. Tabs use a space advance. Selection offsets count UTF-16 units in the
        displayed source, including hidden controls, after newline normalization, case conversion and rich marker
        removal. Common combining marks, flag pairs, emoji modifiers and joiner sequences stay together at breaks and
        during ellipsis, but their glyphs are still drawn separately. An indivisible group can exceed the line width.
      </p>

      <p>
        The bundled face covers Latin-1 and selected punctuation. Kerning and per-codepoint fallback do not implement
        bidi, full Unicode segmentation, GPOS positioning, complex-script/ligature shaping, editable text or automatic
        emoji fallback. Use native DOM text/editing for those requirements.
      </p>
      <p>
        Generate custom atlases with the <a href="#font-cli">packaged font CLI</a>. It uses the bundled WASI compiler
        and works without CMake, FreeType installation, native executables or network access. Font licenses remain with
        their fonts. Native tools are needed only to rebuild the compiler itself.
      </p>
      <p>
        The texture budget is a soft LRU budget. Recently visible textures remain resident even if they exceed it. SVGs
        are quantized and rasterized at the requested pixel size. Cross-origin image and font URLs require CORS headers.
      </p>
    </>
  );
}
