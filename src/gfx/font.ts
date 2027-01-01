// MSDF fonts: metrics from msdf-atlas-gen's JSON, text layout (word wrap,
// alignment, tracking, **emphasis** runs) into glyph quads in CSS pixels.

import { present } from '../present.ts';
import { invisible, wrapParagraph, type Scalar } from './atlas-wrap.ts';
import type { TextureResource as Texture } from '../platform/contracts.ts';

export type FontName = string;
/** An explicitly ordered list of registered faces. No implicit system-font lookup. */
export type FontFamily = FontName | readonly FontName[];

/** Opt-in, root-local diagnostic. Does not contain the original text or game state. */
export interface FontDiagnostic {
  type: 'missing-glyph';
  codePoint: number;
  character: string;
  fonts: readonly FontName[];
  replacement: '?';
  message: string;
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface AtlasJson {
  atlas: {
    distanceRange: number;
    size: number;
    width: number;
    height: number;
    type?: 'msdf' | 'mtsdf';
    yOrigin?: 'top';
  };
  metrics: { emSize: number; lineHeight: number; ascender: number; descender: number };
  glyphs: { unicode: number; advance: number; planeBounds?: Bounds; atlasBounds?: Bounds }[];
  /** Additive pair adjustments, in the same emSize units as glyph advances. */
  kerning?: { unicode1: number; unicode2: number; advance: number }[];
}

/** Validate external data before it reaches text measurement or GPU allocation. */
export function validateFontMetrics(value: unknown): AtlasJson {
  const fail = (detail: string): never => {
    throw new Error(`Invalid font metrics: ${detail}`);
  };
  if (!value || typeof value !== 'object') fail('expected an object');
  const json = value as AtlasJson;
  const atlas = json.atlas,
    metrics = json.metrics;
  if (!atlas || !metrics || !Array.isArray(json.glyphs)) fail('atlas, metrics and glyphs are required');
  if (atlas.yOrigin !== undefined && atlas.yOrigin !== 'top') fail('only top-origin atlases are supported');
  if (atlas.type !== undefined && atlas.type !== 'msdf' && atlas.type !== 'mtsdf')
    fail('atlas.type must be msdf or mtsdf');
  for (const key of ['width', 'height'] as const)
    if (!Number.isInteger(atlas[key]) || atlas[key] < 1 || atlas[key] > 16384)
      fail(`atlas.${key} must be an integer from 1 to 16384`);
  for (const [key, number] of Object.entries({
    size: atlas.size,
    distanceRange: atlas.distanceRange,
    emSize: metrics.emSize,
    lineHeight: metrics.lineHeight,
  }))
    if (!Number.isFinite(number) || number <= 0) fail(`${key} must be positive and finite`);
  if (
    !Number.isFinite(metrics.ascender) ||
    !Number.isFinite(metrics.descender) ||
    metrics.ascender >= metrics.descender
  )
    fail('ascender and descender must use top-origin, finite coordinates');
  if (!json.glyphs.length || json.glyphs.length > 65536) fail('provide between 1 and 65536 glyphs');
  const seen = new Set<number>();
  for (const glyph of json.glyphs) {
    if (
      !glyph ||
      !Number.isInteger(glyph.unicode) ||
      glyph.unicode < 0 ||
      glyph.unicode > 0x10ffff ||
      (glyph.unicode >= 0xd800 && glyph.unicode <= 0xdfff)
    )
      fail('glyph Unicode values must be scalar codepoints');
    if (seen.has(glyph.unicode)) fail(`duplicate glyph U+${glyph.unicode.toString(16)}`);
    seen.add(glyph.unicode);
    if (!Number.isFinite(glyph.advance)) fail('glyph advances must be finite');
    if (Boolean(glyph.planeBounds) !== Boolean(glyph.atlasBounds))
      fail('planeBounds and atlasBounds must appear together');
    for (const bounds of [glyph.planeBounds, glyph.atlasBounds]) {
      if (!bounds) continue;
      if (!['left', 'top', 'right', 'bottom'].every((key) => Number.isFinite(bounds[key as keyof Bounds])))
        fail('glyph bounds must be finite');
      if (bounds.left > bounds.right || bounds.top > bounds.bottom)
        fail('glyph bounds must use top-origin coordinates');
    }
    const bounds = glyph.atlasBounds;
    if (bounds && (bounds.left < 0 || bounds.top < 0 || bounds.right > atlas.width || bounds.bottom > atlas.height))
      fail('glyph bounds exceed the atlas');
  }
  if (!seen.has(63) || !seen.has(32)) fail("include space and '?' fallback glyphs");
  if (json.kerning !== undefined) {
    if (!Array.isArray(json.kerning) || json.kerning.length > 262144)
      fail('kerning must be an array with at most 262144 pairs');
    const pairs = new Set<number>();
    for (const pair of json.kerning) {
      if (!pair || !seen.has(pair.unicode1) || !seen.has(pair.unicode2) || !Number.isFinite(pair.advance))
        fail('kerning pairs must reference atlas glyphs and have finite advances');
      const key = pair.unicode1 * 0x110000 + pair.unicode2;
      if (pairs.has(key)) fail('duplicate kerning pair');
      pairs.add(key);
    }
  }
  return json;
}

interface Glyph {
  advance: number;
  plane?: Bounds;
  uv?: [number, number, number, number];
}

export class Font {
  readonly glyphs = new Map<number, Glyph>();
  readonly #kerning = new Map<number, number>();
  readonly distanceRange: number;
  readonly atlasEm: number;
  readonly lineHeight: number;
  readonly ascender: number;
  readonly descender: number;

  readonly name: FontName;
  readonly index: number;
  readonly texture: Texture;

  constructor(name: FontName, index: number, json: AtlasJson, texture: Texture) {
    validateFontMetrics(json);
    if (texture.width !== json.atlas.width || texture.height !== json.atlas.height)
      throw new Error(`Font atlas dimensions do not match metrics: ${name}`);
    this.name = name;
    this.index = index;
    this.texture = texture;
    this.distanceRange = json.atlas.distanceRange;
    this.atlasEm = json.atlas.size;
    const em = json.metrics.emSize;
    this.lineHeight = json.metrics.lineHeight / em;
    this.ascender = json.metrics.ascender / em;
    this.descender = json.metrics.descender / em;
    const { width, height } = json.atlas;
    for (const g of json.glyphs) {
      const a = g.atlasBounds;
      this.glyphs.set(g.unicode, {
        advance: g.advance / em,
        ...(g.planeBounds
          ? {
              plane: {
                left: g.planeBounds.left / em,
                top: g.planeBounds.top / em,
                right: g.planeBounds.right / em,
                bottom: g.planeBounds.bottom / em,
              },
            }
          : {}),
        ...(a
          ? {
              uv: [a.left / width, a.top / height, a.right / width, a.bottom / height] as [
                number,
                number,
                number,
                number,
              ],
            }
          : {}),
      });
    }
    for (const pair of json.kerning ?? [])
      this.#kerning.set(pair.unicode1 * 0x110000 + pair.unicode2, pair.advance / em);
  }

  kerning(left: number, right: number): number {
    return this.#kerning.get(left * 0x110000 + right) ?? 0;
  }

  glyph(code: number): Glyph {
    return this.glyphs.get(code) ?? present(this.glyphs.get(63), 'replacement glyph (?)');
  }
}

export interface TextStyle {
  font: FontFamily;
  size: number;
  lineHeight?: number; // multiplier of the font's natural line height
  tracking?: number; // extra letter spacing, in em
  align?: 'left' | 'center' | 'right';
  upper?: boolean;
  rich?: boolean; // parse **emphasis**
  /** Optional atlas policy. Omit to preserve legacy word wrapping. */
  wrap?: 'normal' | 'anywhere' | 'none';
  maxLines?: number;
  ellipsis?: boolean;
  kerning?: boolean;
  /** Sorted stretches that do not overlap, with their own face, size or spacing. */
  spans?: readonly ShapeSpan[];
}

/** Ranges are UTF-16 indexes in the source text. Omitted values come from the text's own style. */
export interface ShapeSpan {
  /** Native faces can use weight during shaping. */
  weight?: number;
  start: number;
  end: number;
  font?: FontFamily;
  size?: number;
  tracking?: number;
  lineHeight?: number;
  /** Room around longer stretches that start here, before their first and after their last character. */
  pads?: readonly { end: number; room: number; order: number }[];
}

/** One line's part of a span. Vertical distances are from the baseline, down is positive. */
export interface ShapedRun {
  span: number;
  line: number;
  x0: number;
  x1: number;
  lead: number;
  tail: number;
  baseline: number;
  size: number;
  ascender: number;
  descender: number;
}

export interface ShapedGlyph {
  start: number;
  end: number;
  font: FontName;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  uv: [number, number, number, number];
  emphasis: boolean;
  /** Set inside a span: its index and font size. */
  span?: number;
  size?: number;
}

export interface ShapedText {
  runs?: ShapedRun[];
  width: number;
  height: number;
  lines: number;
  glyphs: ShapedGlyph[];
  /** Advance geometry in layout pixels, including spaces; independent of glyph ink. */
  selection: TextSelectionLayout;
}

export interface TextSelectionCell {
  start: number;
  end: number;
  x0: number;
  x1: number;
  line: number;
}
export interface TextSelectionLine {
  start: number;
  end: number;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface TextSelectionLayout {
  text: string;
  cells: TextSelectionCell[];
  lines: TextSelectionLine[];
}

/** A span as resolved for layout. */
export interface CharSpan {
  index: number;
  fonts: Font[];
  size: number;
  tracking: number;
  lineHeight: number;
  /** Shares the text's own faces, size and line height, so it belongs to the text's own line box. */
  inherits: boolean;
}
/** Where a source character sits in its span. */
export interface CharSpot {
  span: CharSpan;
  lead: number;
  tail: number;
}
export interface ResolvedChar {
  spot?: CharSpot;
  joined?: boolean;
  discretionary?: boolean;
  code: number;
  font: Font;
  glyph: Glyph;
  emphasis: boolean;
}
/** A character with the UTF-16 range it covers in the plain text. */
export interface PlacedChar extends ResolvedChar {
  start: number;
  end: number;
}
interface TextLine {
  chars: PlacedChar[];
  width: number;
  start: number;
}

const SHAPE_STYLE_KEYS = [
  'size',
  'lineHeight',
  'tracking',
  'align',
  'upper',
  'rich',
  'wrap',
  'maxLines',
  'ellipsis',
  'kerning',
  'spans',
] as const;
interface ShapeStyle {
  input: TextStyle;
  names: string[];
  fonts: Font[];
  spans: CharSpan[];
  prefix: string;
}

// A reusable label must not hold a shaped run past eviction. Keep its lookup
// inside the owning book rather than adding a second, unbounded glyph cache.
const shapeKeys = new WeakMap<ShapedText, string>();
const shapeCaches = new WeakMap<FontBook, ReadonlyMap<string, ShapedText>>();
export function shapeKey(shape: ShapedText) {
  return shapeKeys.get(shape);
}
export function cachedShape(book: FontBook, key: string) {
  return shapeCaches.get(book)?.get(key);
}

export class FontBook {
  readonly #fonts = new Map<FontName, Font>();
  readonly #cache = new Map<string, ShapedText>();
  #styleKeys = new WeakMap<TextStyle, ShapeStyle>();
  readonly #reported = new Set<string>();
  readonly #onDiagnostic?: (diagnostic: FontDiagnostic) => void;
  #cachedGlyphs = 0;
  #generation = 0;

  constructor(onDiagnostic?: (diagnostic: FontDiagnostic) => void) {
    this.#onDiagnostic = onDiagnostic;
    shapeCaches.set(this, this.#cache);
  }

  get defaultName(): string {
    const name = this.#fonts.keys().next().value;
    if (!name) throw new Error('No font is registered');
    return name;
  }

  #clearCache() {
    this.#generation++;
    this.#cache.clear();
    this.#styleKeys = new WeakMap();
    this.#cachedGlyphs = 0;
  }
  add(font: Font) {
    if (this.#fonts.has(font.name)) throw new Error(`Duplicate font: ${font.name}`);
    if (this.#fonts.size >= 4) throw new Error('At most four font atlases are supported');
    this.#fonts.set(font.name, font);
    this.#clearCache();
  }
  get(name: FontName): Font {
    const font = this.#fonts.get(name);
    if (!font) throw new Error(`Unknown font: ${name}`);
    return font;
  }
  all(): Font[] {
    return [...this.#fonts.values()];
  }
  replace(font: Font) {
    if (!this.#fonts.has(font.name)) throw new Error(`Unknown font: ${font.name}`);
    this.#fonts.set(font.name, font);
    this.#clearCache();
  }

  /** Lays out text inside maxWidth (CSS px). Cached; inputs are immutable. */
  shape(text: string, style: TextStyle, maxWidth = Infinity): ShapedText {
    if (
      !Number.isFinite(style.size) ||
      style.size <= 0 ||
      !Number.isFinite(style.lineHeight ?? 1) ||
      (style.lineHeight ?? 1) <= 0 ||
      !Number.isFinite(style.tracking ?? 0)
    )
      throw new Error('Font size/line height must be positive and text spacing must be finite');
    if (Number.isNaN(maxWidth)) throw new Error('Text width cannot be NaN');
    maxWidth = Math.max(0, maxWidth);
    if (style.maxLines !== undefined && (!Number.isInteger(style.maxLines) || style.maxLines < 0))
      throw new Error('maxLines must be a nonnegative integer');
    if (style.wrap !== undefined && style.wrap !== 'normal' && style.wrap !== 'anywhere' && style.wrap !== 'none')
      throw new Error('Invalid atlas wrap policy');
    let descriptor = this.#styleKeys.get(style);
    const input = descriptor?.input;
    const family = style.font;
    const sameFamily =
      descriptor &&
      (typeof family === 'string'
        ? descriptor.names.length === 1 && descriptor.names[0] === family
        : descriptor.names.length === family.length && descriptor.names.every((name, i) => name === family[i]));
    if (!descriptor || !sameFamily || SHAPE_STYLE_KEYS.some((key) => input?.[key] !== style[key])) {
      const names = this.#names(family);
      const fonts = names.map((name) => this.get(name));
      const spans = (style.spans ?? []).map((span, index): CharSpan => {
        const size = span.size ?? style.size;
        const tracking = span.tracking ?? style.tracking ?? 0;
        const lineHeight = span.lineHeight ?? style.lineHeight ?? 1;
        // Zero keeps a span out of its line's height, as in CSS.
        if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(lineHeight) || lineHeight < 0)
          throw new Error('Text span font size must be positive and its line height nonnegative');
        if (!Number.isFinite(tracking)) throw new Error('Text span spacing must be finite');
        const faces = span.font === undefined ? fonts : this.#names(span.font).map((name) => this.get(name));
        return {
          index,
          fonts: faces,
          size,
          tracking: tracking * size,
          lineHeight,
          inherits:
            size === style.size &&
            lineHeight === (style.lineHeight ?? 1) &&
            faces.length === fonts.length &&
            faces.every((face, i) => face === fonts[i]),
        };
      });
      descriptor = {
        input: { ...style },
        names,
        fonts,
        spans,
        prefix: JSON.stringify([
          this.#generation,
          names,
          style.size,
          style.lineHeight ?? 1,
          style.tracking ?? 0,
          style.align ?? 'left',
          !!style.upper,
          !!style.rich,
          style.wrap,
          style.maxLines ?? 0,
          !!style.ellipsis,
          style.kerning !== false,
          style.spans?.length ? style.spans : 0,
        ]),
      };
      this.#styleKeys.set(style, descriptor);
    }
    // NUL cannot occur literally inside the JSON prefix or numeric width. Text
    // is the final component, so its contents do not need escaping each frame.
    const key = `${descriptor.prefix}\0${maxWidth}\0${text}`;
    let shaped = this.#cache.get(key);
    if (shaped) {
      this.#cache.delete(key);
      this.#cache.set(key, shaped);
    } else {
      shaped = this.#layout(text, style, maxWidth, descriptor.fonts, descriptor.spans);
      if (text.length <= 16384 && shaped.glyphs.length <= 16384) {
        while (this.#cache.size >= 2000 || this.#cachedGlyphs + shaped.glyphs.length > 100000) {
          const oldest = this.#cache.keys().next().value;
          if (oldest === undefined) break;
          this.#cachedGlyphs -= this.#cache.get(oldest)?.glyphs.length ?? 0;
          this.#cache.delete(oldest);
        }
        shapeKeys.set(shaped, key);
        this.#cache.set(key, shaped);
        this.#cachedGlyphs += shaped.glyphs.length;
      }
    }
    return shaped;
  }

  #names(family: FontFamily) {
    const names = typeof family === 'string' ? [family] : [...family];
    if (!names.length || names.length > 4 || new Set(names).size !== names.length)
      throw new Error('Provide a font name or an ordered chain of one to four unique font names');
    return names;
  }

  #resolve(code: number, emphasis: boolean, fonts: Font[]): ResolvedChar {
    for (const font of fonts) {
      const glyph = font.glyphs.get(code);
      if (glyph) return { code, font, glyph, emphasis };
    }
    if (this.#onDiagnostic && this.#reported.size < 1024) {
      const names = fonts.map((font) => font.name);
      const key = JSON.stringify([names, code]);
      if (!this.#reported.has(key)) {
        this.#reported.add(key);
        const character = String.fromCodePoint(code);
        this.#onDiagnostic({
          type: 'missing-glyph',
          codePoint: code,
          character,
          fonts: names,
          replacement: '?',
          message: `Missing glyph U+${code.toString(16).toUpperCase().padStart(4, '0')} in [${names.join(', ')}]; rendering '?'. Add the codepoint to a font charset and regenerate its atlas, or register a face containing it in this fontFamily chain.`,
        });
      }
    }
    const font = present(fonts[0], 'primary font');
    return { code: 63, font, glyph: font.glyph(63), emphasis };
  }

  #advance(style: TextStyle) {
    const size = style.size,
      tracking = (style.tracking ?? 0) * size;
    return (previous: ResolvedChar | undefined, char: ResolvedChar) => {
      const spot = char.spot;
      if (spot || previous?.spot) {
        const own = spot?.span.size ?? size;
        const joined =
          style.kerning !== false && previous?.font === char.font && (previous.spot?.span.size ?? size) === own;
        return (
          (spot?.lead ?? 0) +
          (joined ? char.font.kerning(previous.code, char.code) * own : 0) +
          char.glyph.advance * own +
          (spot ? spot.span.tracking + spot.tail : tracking)
        );
      }
      const pair =
        style.kerning !== false && previous?.font === char.font
          ? char.font.kerning(previous.code, char.code) * size
          : 0;
      return pair + char.glyph.advance * size + tracking;
    };
  }

  /** Single-line editing uses every advance, including spaces omitted at a wrapping boundary. */
  measureLine(text: string, style: TextStyle) {
    const { height } = this.shape(text, style);
    const fonts = present(this.#styleKeys.get(style), 'shaped style').fonts;
    const advance = this.#advance(style);
    let width = 0,
      previous: ResolvedChar | undefined;
    const offsets = [0];
    for (const character of text) {
      const code = character.codePointAt(0) ?? 0;
      if (character.length === 2) offsets.push(width);
      if (style.wrap && invisible(code)) {
        offsets.push(width);
        continue;
      }
      const current = this.#resolve(style.wrap && code === 9 ? 32 : code, false, fonts);
      width += advance(previous, current);
      previous = current;
      offsets.push(width);
    }
    return { width, height, offsets };
  }

  #layout(raw: string, style: TextStyle, maxWidth: number, fonts: Font[], spans: CharSpan[]): ShapedText {
    const primary = present(fonts[0], 'primary font');
    const size = style.size;
    const tracking = (style.tracking ?? 0) * size;
    const advance = this.#advance(style);
    const measure = (chars: ResolvedChar[], previous?: ResolvedChar) => {
      let width = 0;
      for (const char of chars) {
        width += advance(previous, char);
        previous = char;
      }
      return width;
    };
    let line: TextLine = { chars: [], width: 0, start: 0 };
    const lines = [line];
    const nextLine = (start: number) => {
      line = { chars: [], width: 0, start };
      lines.push(line);
    };
    const append = (char: PlacedChar) => {
      line.width += advance(line.chars.at(-1), char);
      line.chars.push(char);
    };
    let pendingSpaces: PlacedChar[] = [];
    let word: PlacedChar[] = [];
    const flush = () => {
      const [first] = word;
      if (!first) return;
      const last = pendingSpaces.at(-1) ?? line.chars.at(-1);
      const needed = measure(pendingSpaces, line.chars.at(-1)) + measure(word, last);
      if (line.chars.length && line.width + needed > maxWidth + 0.01) {
        nextLine(first.start);
        pendingSpaces = [];
      }
      // Whitespace at a wrapping boundary is discarded; explicit leading spaces survive.
      for (const char of pendingSpaces) append(char);
      pendingSpaces = [];
      for (const char of word) {
        if (line.chars.length && line.width + advance(line.chars.at(-1), char) > maxWidth + 0.01) nextLine(char.start);
        append(char);
      }
      word = [];
    };
    const normalized = raw.replace(/\r\n?/g, '\n');
    const text = style.upper ? normalized.toUpperCase() : normalized;
    const locate = spans.length ? spots(raw, text, style, spans) : undefined;
    const face = (code: number, strong: boolean, spot: CharSpot | undefined): ResolvedChar => {
      const char = this.#resolve(code, strong, spot?.span.fonts ?? fonts);
      if (spot) char.spot = spot;
      return char;
    };
    let plain = '';
    const resolve = (code: number, value: string, spot: CharSpot | undefined) => {
      const start = plain.length;
      plain += value;
      return { ...face(code, emphasis, spot), start, end: plain.length };
    };
    const scalars: Scalar[] = [];
    const hyphens = new Map<Font[], number | undefined>();
    const hyphenAt = (spot: CharSpot | undefined) => {
      const faces = spot?.span.fonts ?? fonts;
      if (!hyphens.has(faces))
        hyphens.set(
          faces,
          [0x2010, 45].find((c) => faces.some((font) => font.glyphs.has(c))),
        );
      return hyphens.get(faces);
    };
    const finish = () => {
      if (style.wrap) {
        wrapParagraph(
          scalars,
          style.wrap,
          maxWidth,
          hyphenAt,
          (code, scalar) => face(code, scalar.emphasis, scalar.spot),
          advance,
          append,
          (start) => {
            // Discard an over-wide indent instead of inserting a phantom line.
            if (line.chars.length) nextLine(start);
            else line.start = start;
          },
        );
        scalars.length = 0;
      } else flush();
    };
    let emphasis = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charAt(i);
      if (style.rich && ch === '*' && text[i + 1] === '*') {
        emphasis = !emphasis;
        i++;
      } else if (ch === '\n') {
        finish();
        pendingSpaces = [];
        plain += '\n';
        nextLine(plain.length);
      } else if (style.wrap) {
        const code = text.codePointAt(i) ?? 0;
        if (code > 0xffff) i++;
        const start = plain.length;
        plain += String.fromCodePoint(code);
        const spot = locate?.(code > 0xffff ? i - 1 : i);
        scalars.push({ code, start, end: plain.length, emphasis, ...(spot ? { spot } : {}) });
      } else if (ch === ' ') {
        flush();
        pendingSpaces.push(resolve(32, ' ', locate?.(i)));
      } else {
        const code = text.codePointAt(i) ?? 0;
        if (code > 0xffff) i++;
        word.push(resolve(code, String.fromCodePoint(code), locate?.(code > 0xffff ? i - 1 : i)));
      }
    }
    finish();
    const overflows =
      style.wrap &&
      (style.wrap === 'none' || style.ellipsis) &&
      lines.length === style.maxLines &&
      line.width > maxWidth + 0.01;
    if (style.maxLines && (lines.length > style.maxLines || overflows)) {
      lines.length = style.maxLines;
      line = lines.at(-1) ?? line;
      const removeCluster = () => {
        for (let last = line.chars.pop(); last; last = last.joined ? line.chars.pop() : undefined)
          line.width -= advance(line.chars.at(-1), last);
        if (!line.chars.length) line.width = 0;
      };
      if (style.ellipsis) {
        if (line.chars.at(-1)?.discretionary) removeCluster();
        const codes = fonts.some((font) => font.glyphs.has(0x2026)) ? [0x2026] : [46, 46, 46];
        let marker = codes.map((code) => this.#resolve(code, false, fonts));
        // A marker that cannot fit is omitted instead of drawing beyond the box.
        if (measure(marker) > maxWidth) marker = [];
        while (line.chars.length && line.width + measure(marker, line.chars.at(-1)) > maxWidth + 0.01) {
          removeCluster();
        }
        plain = plain.slice(0, line.chars.at(-1)?.end ?? line.start);
        for (const char of marker) {
          const start = plain.length;
          plain += String.fromCodePoint(char.code);
          append({ ...char, start, end: plain.length });
        }
      } else if (style.wrap === 'none') {
        while (line.chars.length && line.width > maxWidth + 0.01) removeCluster();
      }
      plain = plain.slice(0, line.chars.at(-1)?.end ?? line.start);
    }
    const natural = lines.reduce((maximum, current) => Math.max(maximum, current.width), 0);
    const boxWidth = Number.isFinite(maxWidth) ? Math.max(natural, maxWidth) : natural;
    const glyphs: ShapedGlyph[] = [];
    const selection: TextSelectionLayout = { text: plain, cells: [], lines: [] };
    const runs: ShapedRun[] = [];
    let height = 0;
    for (const current of lines) {
      // All faces share a baseline; fallback metrics enlarge the line, never shrink it.
      const own = lineMetrics(primary);
      const spanned = new Map<CharSpan, LineMetrics>();
      for (const { spot, font } of current.chars) {
        if (!spot || spot.span.inherits) enlarge(own, font);
        if (!spot) continue;
        const { span } = spot;
        const metrics = spanned.get(span) ?? lineMetrics(present(span.fonts[0], 'primary font'));
        spanned.set(span, metrics);
        enlarge(metrics, font);
      }
      const content = own.descender - own.ascender;
      let lineH = Math.max(own.lineHeight, content) * size * (style.lineHeight ?? 1);
      let above = (lineH - content * size) / 2 - own.ascender * size;
      if (locate) {
        // Every span shares the baseline and can only make room around the text's own line.
        let below = lineH - above;
        for (const [span, { ascender, descender, lineHeight }] of spanned) {
          if (span.inherits) continue;
          const box = Math.max(lineHeight, descender - ascender) * span.size * span.lineHeight;
          if (!box) continue;
          const top = (box - (descender - ascender) * span.size) / 2 - ascender * span.size;
          above = Math.max(above, top);
          below = Math.max(below, box - top);
        }
        lineH = above + below;
      }
      const baseline = height + above;
      let pen =
        style.align === 'center'
          ? (boxWidth - current.width) / 2
          : style.align === 'right'
            ? boxWidth - current.width
            : 0;
      let previous: ResolvedChar | undefined;
      selection.lines.push({
        start: current.start,
        end: current.chars.at(-1)?.end ?? current.start,
        x: pen,
        y: height,
        width: current.width,
        height: lineH,
      });
      for (const char of current.chars) {
        const g = char.glyph;
        const step = advance(previous, char);
        const spot = char.spot;
        if (spot) {
          const { span, lead, tail } = spot;
          let run = runs.at(-1);
          if (run?.span !== span.index || run.line !== selection.lines.length - 1) {
            const { ascender, descender } = present(spanned.get(span), 'span metrics');
            run = {
              span: span.index,
              line: selection.lines.length - 1,
              x0: pen,
              x1: pen,
              lead,
              tail: 0,
              baseline,
              size: span.size,
              ascender: ascender * span.size,
              descender: descender * span.size,
            };
            runs.push(run);
          }
          run.x1 = pen + step;
          run.tail = tail;
        }
        selection.cells.push({
          start: char.start,
          end: char.end,
          x0: pen,
          x1: pen + step,
          line: selection.lines.length - 1,
        });
        const em = spot?.span.size ?? size;
        const after = g.advance * em + (spot ? spot.span.tracking + spot.tail : tracking);
        pen += step - after;
        if (g.plane && g.uv)
          glyphs.push({
            start: char.start,
            end: char.end,
            font: char.font.name,
            x0: pen + g.plane.left * em,
            y0: baseline + g.plane.top * em,
            x1: pen + g.plane.right * em,
            y1: baseline + g.plane.bottom * em,
            uv: g.uv,
            emphasis: char.emphasis,
            ...(spot ? { span: spot.span.index, size: em } : {}),
          });
        pen += after;
        previous = char;
      }
      height += lineH;
    }
    return {
      width: Math.ceil(natural),
      height: Math.ceil(height),
      lines: lines.length,
      glyphs,
      selection,
      ...(runs.length ? { runs } : {}),
    };
  }
}

type LineMetrics = Pick<Font, 'ascender' | 'descender' | 'lineHeight'>;
const lineMetrics = ({ ascender, descender, lineHeight }: LineMetrics) => ({ ascender, descender, lineHeight });
function enlarge(line: ReturnType<typeof lineMetrics>, font: LineMetrics) {
  line.ascender = Math.min(line.ascender, font.ascender);
  line.descender = Math.max(line.descender, font.descender);
  line.lineHeight = Math.max(line.lineHeight, font.lineHeight);
}
/** Finds the span at a range of the displayed text, asked in increasing order. */
function spots(raw: string, text: string, style: TextStyle, spans: CharSpan[]) {
  const ranges = present(style.spans, 'text spans');
  // Line ending normalization and capitals can change the length of the text, and cancel each other out.
  let source: number[] | undefined;
  if (raw !== text) {
    source = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === '\r' && raw[i + 1] === '\n') continue;
      const value = String.fromCodePoint(raw.codePointAt(i) ?? 0);
      const shown = style.upper ? value.toUpperCase() : value;
      for (let unit = 0; unit < shown.length; unit++) source.push(i + Math.min(unit, value.length - 1));
      i += value.length - 1;
    }
  }
  const at = (index: number) => (source ? (source[index] ?? raw.length) : index);
  const leads = new Map<number, number>();
  const tails = new Map<number, number>();
  const pads = ranges
    .flatMap(({ start, pads: own }) => (own ?? []).map((pad) => ({ ...pad, start })))
    .sort((a, b) => a.order - b.order);
  if (pads.some(({ room }) => room)) {
    // Room goes beside the first and last characters that are drawn, not beside emphasis markers and controls.
    const drawn = drawnCharacters(text, style);
    for (const { start, end, room } of pads) {
      const first = drawn.find((index) => at(index) >= start);
      const last = drawn.findLast((index) => at(index) < end);
      if (first === undefined || last === undefined || last < first) continue;
      // The padding of a later span replaces what the earlier ones left at the characters it covers.
      for (const edge of [leads, tails]) for (const at of edge.keys()) if (at >= first && at <= last) edge.delete(at);
      leads.set(first, room);
      tails.set(last, room);
    }
  }
  let next = 0;
  return (from: number): CharSpot | undefined => {
    const start = at(from);
    let range = ranges[next];
    while (range && range.end <= start) range = ranges[++next];
    const span = spans[next];
    if (!range || !span || range.start > start) return;
    return { span, lead: leads.get(from) ?? 0, tail: tails.get(from) ?? 0 };
  };
}
/** Where each character with a glyph of its own starts. */
function drawnCharacters(text: string, style: TextStyle) {
  const drawn: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (style.rich && text[i] === '*' && text[i + 1] === '*') {
      i++;
      continue;
    }
    const code = text.codePointAt(i) ?? 0;
    if (code !== 10 && !(style.wrap && invisible(code))) drawn.push(i);
    if (code > 0xffff) i++;
  }
  return drawn;
}
