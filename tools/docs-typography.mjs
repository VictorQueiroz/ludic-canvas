/** @import { CodeRenderer } from './docs-code.mjs' */

/** @param {CodeRenderer['code']} code */
export function typographyGuide(code) {
  return `<p>Browser-rendered Text supports selection and plain-text copying. Try the <a href="/selection/">text selection examples</a>. Use inherited <code>userSelect</code> policies to opt out or select a reference atomically; native fields retain their own editing selection.</p><p>Pass <code>textSelection: false</code> to disable canvas selection for a root, or customize the highlight and handles with <code>textSelection: { color: '#295cc0', handleColor: '#77e0ca', platform: 'android' }</code>. By default the root uses iOS or Android colors and touch controls on those devices, including iPads requesting desktop pages. Set <code>platform</code> to <code>desktop</code> to keep the desktop palette. Explicit colors take precedence. Presentation settings do not change browser word boundaries. After painting, <code>root.selection?.selectAll()</code> selects the eligible text in view. Read it with <code>root.selection?.text()</code>, request <code>root.selection?.copy()</code> in a user gesture or dismiss it with <code>root.selection?.clear()</code>.</p><h3>Kerning and explicit font fallback</h3><p>Register one to four MSDF/MTSDF faces. The first is the default. Set <code>fontFamily</code> to a registered name or an ordered array of one to four unique registered names. Each codepoint uses the first face containing it; system fonts are never consulted. Every atlas must include space and question mark. A codepoint absent from the complete chain renders as <code>?</code> from its primary face.</p>${code(
    `const ui = await createUI({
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
);`,
    'tsx',
    'Explicit font coverage',
  )}<p>Measurement, wrapping, alignment, ellipsis and drawing use the same selected glyph and face. Fallback faces share a baseline, and their metrics may enlarge a line. Atlas pair adjustments apply between adjacent glyphs from the same face, including across emphasis markers; line and face boundaries reset pair context. Set <code>fontKerning: 'none'</code> for unkerned spacing. Trailing spaces are excluded from line width.</p><p>The optional atlas <code>kerning</code> array uses <code>{ unicode1, unicode2, advance }</code> records. Advance is an additive pair adjustment in the same <code>metrics.emSize</code> units as glyph advances. Existing JSON without pairs stays supported. The CLI extracts legacy FreeType <code>kern</code> pairs; a GPOS-only font can export zero pairs. Rebuild old generated atlases to acquire available pairs.</p><p><code>onFontDiagnostic</code> is opt-in and runs in a microtask after synchronous layout. It reports the missing codepoint, ordered font names, replacement and a suggested charset/fallback fix; it does not include the original string. Reports are deduplicated per codepoint/ordered chain and capped at 1024 per root lifetime. Throwing callbacks go to <code>onError</code>. Add missing characters to the CLI charset/characters configuration and regenerate.</p><h3>Styled spans in one Text</h3><p>Give atlas <code>Text</code> a <code>spans</code> array to restyle ranges of its children. Every span shares the paragraph's line breaking, baseline and selection.</p>${code(
    `const message = 'Run npm test before you publish.';
<Text
  spans={[
    { start: 4, end: 12, style: { fontFamily: 'mono', background: '#1d2420', paddingX: 5, borderRadius: 4 } },
    { start: 24, end: 31, style: { color: '#c6f486', textDecoration: 'underline' } },
  ]}
  style={{ textWrap: 'normal' }}
>
  {message}
</Text>;`,
    'tsx',
    'Inline code and emphasis',
  )}<p><code>start</code> and <code>end</code> are UTF-16 indexes in the children, before capitals or rich markers are applied; <code>end</code> is exclusive. Spans can nest or overlap. A later span wins for each property it sets, and anything left out comes from the spans under it, then from the Text. A span can change color, face, size, letter spacing, weight, decoration and background. A larger span makes its line taller; set its <code>lineHeight</code> to 0 to keep the line as it is. <code>paddingX</code> adds room at the two ends of the span, not where it wraps. Changing only colors or decoration does not lay the text out again. Hosts with native text do not support spans yet and report an error.</p><h3>Atlas wrapping</h3>
<p>Leave <code>textWrap</code> unset for the default word and codepoint breaks. On atlas Text, set <code>style={{ textWrap: 'normal' }}</code> to prefer spaces, dashes, hyphens inside words and East Asian boundaries while avoiding opening punctuation at the end of a line and closing punctuation at the start where possible. Long words still break to fit. Choose <code>'anywhere'</code> for dense labels or <code>'none'</code> to break only at explicit newlines. Unwrapped text can overflow; for a single fitted label set <code>maxLines: 1</code> and <code>textOverflow: 'ellipsis'</code>. Native text and editors keep their own policies.</p>
<p>All three modes hide zero-width spaces and soft hyphens. The first two can break there, showing a hyphen at a taken soft break only if a glyph fits. Tabs use a space advance. Selection offsets count UTF-16 units in the displayed source, including hidden controls, after newline normalization, case conversion and rich marker removal. Common combining marks, flag pairs, emoji modifiers and joiner sequences stay together at breaks and during ellipsis, but their glyphs are still drawn separately. An indivisible group can exceed the line width.</p>
<p>The bundled face covers Latin-1 and selected punctuation. Kerning and per-codepoint fallback do not implement bidi, full Unicode segmentation, GPOS positioning, complex-script/ligature shaping, editable text or automatic emoji fallback. Use native DOM text/editing for those requirements.</p>`;
}
