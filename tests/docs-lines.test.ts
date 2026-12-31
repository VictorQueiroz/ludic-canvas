import { describe, expect, it } from 'vitest';
import { advance } from '../docs/canvas/fonts.ts';
import { setLines, type RunStyle } from '../docs/canvas/lines.ts';

const body: RunStyle = { face: 'body', size: 16, tracking: 0, inset: 0 };
const chip: RunStyle = { face: 'mono', size: 14, tracking: 0, inset: 5 };
const width = (text: string, style = body) =>
  Array.from(text).reduce((sum, letter) => sum + advance(style.face, letter.charCodeAt(0)) * style.size, 0);
const words = (text: string, limit?: number) =>
  setLines(text, () => body, limit).map((line) => line.runs.map((run) => run.text).join(''));

describe('documentation line setting', () => {
  it('fills a line up to its limit and lets the space at the end hang', () => {
    expect(words('one two three', width('one two'))).toEqual(['one two', 'three']);
    expect(words('one two three', width('one two') - 1)).toEqual(['one', 'two', 'three']);
  });

  it('breaks where a browser does, so selection stays on the painted text', () => {
    expect(words('variable-height rows', width('variable-heig'))).toEqual(['variable-', 'height rows']);
    expect(words('to scroll/focus', width('scroll/focus'))).toEqual(['to', 'scroll/focus']);
    expect(words('version -1', width('version -'))).toEqual(['version', '-1']);
  });

  it('starts a new line at a line break and splits a word only when it cannot fit', () => {
    expect(words('React in.\nGame UI out.')).toEqual(['React in.', 'Game UI out.']);
    const pieces = words('incomprehensible', width('incomp'));
    expect(pieces.join('')).toBe('incomprehensible');
    expect(pieces[0]).toBe('incomp');
  });

  it('places styles side by side with room around an inline code chip', () => {
    const text = 'call frame now';
    const [line] = setLines(text, (index) => (index >= 5 && index < 10 ? chip : body));
    const [before, code, after] = line?.runs ?? [];
    expect([before?.text, code?.text, after?.text]).toEqual(['call ', 'frame', ' now']);
    expect(code?.x).toBeCloseTo(width('call ') + chip.inset);
    expect(code?.width).toBeCloseTo(width('frame', chip));
    expect(after?.x).toBeCloseTo(width('call ') + width('frame', chip) + chip.inset * 2);
    expect(line?.width).toBeCloseTo(width('call ') + width('frame', chip) + chip.inset * 2 + width(' now'));
  });
});
