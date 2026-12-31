/** @import { CodeRenderer } from './docs-code.mjs' */

/** @param {CodeRenderer['code']} code */
export function imageUpdatesGuide(code) {
  return `<p>Vector cache dimensions are rounded for reuse. <code>contain</code> and <code>cover</code> fit the decoded SVG's intrinsic dimensions independently of those physical raster buckets; <code>fill</code> stretches into the destination. Give SVGs explicit intrinsic dimensions for predictable fitting. Asset <code>width</code>/<code>height</code> remain rasterization hints.</p>
<p>For a changing diagram, keep one image identifier and replace its resolver URL before invalidating it:</p>${code(
    `let diagramUrl = initialSvgUrl;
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
}`,
    'tsx',
    'Replace a vector resource',
  )}
<p>Invalidation aborts old loads and releases cached textures for that identifier. Replacement is asynchronous and can briefly leave the image empty; it deletes/reuploads textures rather than mutating a GPU texture in place. Applications own and revoke any object URLs they create. Use ordinary primitives for continuously animated values and keep the existing application frame loop.</p>
<h3>Procedural stroke masks</h3><p>Use <code>rasterizeStrokeMask</code> for round polylines and cubic curves. It returns white, straight RGBA pixels. Tint the result with <code>Image</code> instead of rasterizing a new mask for every color. On portable roots with pixel support, upload the bytes with <code>createImage</code>. In a browser, write them to a live canvas at its actual pixel dimensions:</p>${code(
    `function Mark() {
  const src = useLiveImage(24, 24, (ctx) => {
    const { width, height } = ctx.canvas;
    const bytes = rasterizeStrokeMask({
      width: 24, height: 24,
      strokes: [{ width: 2, points: [[4, 12], [10, 18], [20, 6]] }],
    }, width, height);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(bytes), width, height), 0, 0);
  }, []);
  return src ? <Image src={src} style={{ width: 24, height: 24, tint: '#38bdf8' }} /> : null;
}`,
    'tsx',
    'Generate a check mark',
  )}
<h3>Live canvas images</h3><p>For a browser chart that changes often, draw into a root-owned texture instead of replacing a URL. Pass positive logical dimensions, include every changing drawing input in the dependency list and keep its length constant. The default pixel ratio cap is two.</p>
${code(
  `function Meter({ fraction }: { fraction: number }) {
  const src = useLiveImage(120, 12, (ctx, width, height) => {
    ctx.fillStyle = '#287ac2';
    ctx.fillRect(0, 0, width * fraction, height);
  }, [fraction]);
  return src ? <Image src={src} style={{ width: 120, height: 12 }} /> : null;
}`,
  'tsx',
  'Draw a meter',
)}
<p>Import <code>useLiveImage</code> and <code>Image</code> from <code>ludic-canvas</code>. The hook releases the texture on unmount. For an existing canvas use <code>ui.createLiveImage?.(canvas)</code>, render its <code>id</code>, call <code>update()</code> after drawing and <code>dispose()</code> when finished. Live textures remain resident until invalidated or disposed.</p>
<h3>System font fallback for a missing paragraph</h3>
<p>Keep using Text for paragraphs covered by your font chain. Check your atlas metrics for missing codepoints or collect <code>onFontDiagnostic</code> reports. Diagnostics are asynchronous and deduplicated: match the reported codepoint and font chain against your own content rather than assuming one event per label. When a paragraph needs another face, import <code>createSystemTextMask</code> from <code>ludic-canvas</code> and rasterize only that paragraph.</p>
${code(
  `const mask = createSystemTextMask(paragraph, {
  width: 260, fontSize: 18, maxLines: 3, pixelRatio: devicePixelRatio,
});
const image = ui.createLiveImage!(mask.canvas);
ui.render(
  <Image src={image.id} style={{
    width: mask.width, height: mask.height, fit: 'fill', tint: '#287ac2',
  }} />,
);
// After removing the image, call image.dispose().`,
  'tsx',
  'Tint a browser system font mask',
)}
<p>The logical height is the ceiling of <code>maxLines × lineHeight</code>. The backing canvas scales down to at most 1024 pixels per edge. Explicit newlines count, including blank lines. Text wraps between graphemes, fitting an oversized cluster on its own line. Check <code>mask.truncated</code> for omitted lines. Each call creates a fresh canvas; reuse it across frames and recreate it when the content, size or font environment changes.</p>
<p>This is a browser-only bitmap, not selectable text. It needs Canvas 2D and <code>Intl.Segmenter</code>. Installed glyph coverage and metrics vary, and even color emoji use the same tint. Provide an accessible text equivalent separately. The helper neither changes default Text rendering nor registers or caches any texture.</p>`;
}
