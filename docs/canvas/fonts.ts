import type { AtlasJson, FontSource } from 'ludic-canvas';
import body from './fonts/generated/body.json';
import bodyAtlas from './fonts/generated/body.png';
import mono from './fonts/generated/mono.json';
import monoAtlas from './fonts/generated/mono.png';
import strong from './fonts/generated/strong.json';
import strongAtlas from './fonts/generated/strong.png';

const faces = {
  body: { metrics: body as AtlasJson, atlas: bodyAtlas },
  strong: { metrics: strong as AtlasJson, atlas: strongAtlas },
  mono: { metrics: mono as AtlasJson, atlas: monoAtlas },
};
export type Face = keyof typeof faces;

export const fonts: FontSource[] = Object.entries(faces).map(([name, face]) => ({ name, ...face }));

/** Oxanium has no arrows; Space Mono draws them. */
export const family = (face: Face) => (face === 'mono' ? ['mono'] : [face, 'mono']);

/** The same faces as web fonts, for the page's own selectable text. */
export const webFont = (face: Face, size: number, line: number) =>
  `${face === 'strong' ? 600 : 400} ${size}px/${line}px ${face === 'mono' ? 'ReaderMono' : 'Reader, ReaderMono'}, sans-serif`;

/** The lineHeight multiplier that gives lines of `line` CSS pixels. */
export const leading = (face: Face, size: number, line: number) =>
  line / (size * faces[face].metrics.metrics.lineHeight);

/** Where text sits inside a line box, from its top. */
export function baseline(face: Face, size: number, line: number) {
  const { ascender, descender } = faces[face].metrics.metrics;
  return (line - (descender - ascender) * size) / 2 - ascender * size;
}

const advances = (metrics: AtlasJson) => new Map(metrics.glyphs.map((glyph) => [glyph.unicode, glyph.advance]));
const tables: Record<Face, Map<number, number>> = {
  body: advances(faces.body.metrics),
  strong: advances(faces.strong.metrics),
  mono: advances(faces.mono.metrics),
};
/** Whether a face has a character of its own. */
export const draws = (face: Face, code: number) => tables[face].has(code);
/** One character's advance in ems, from the face that draws it. */
export const advance = (face: Face, code: number) =>
  tables[face].get(code) ?? tables.mono.get(code) ?? tables[face].get(63) ?? 0;
