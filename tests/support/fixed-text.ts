import type { NativeTextProvider } from '../../src/core.ts';
import { present } from '../../src/present.ts';

// Deterministic UTF-16 advances for ownership and geometry tests, not font shaping.
export class FixedText implements NativeTextProvider {
  #next = 0;
  readonly runs = new Map<number, { text: string; advance: number; height: number }>();
  shape(text: string, style: { size: number; lineHeight?: number }, width: number) {
    const id = ++this.#next;
    const advance = style.size * 0.6;
    const columns = Number.isFinite(width) && width > 0 ? Math.max(1, Math.floor(width / advance)) : Infinity;
    const height = style.size * (style.lineHeight ?? 1);
    this.runs.set(id, { text, advance, height });
    return {
      id,
      width: Math.min(columns, text.length) * advance,
      height: height * Math.max(1, Math.ceil(text.length / columns)),
    };
  }
  release(id: number) {
    if (!this.runs.delete(id)) throw new Error('Released unknown text run');
  }
  range(id: number, start: number, end: number) {
    const { advance, height } = present(this.runs.get(id), 'runs entry');
    return [[start * advance, 0, (end - start) * advance, height]] as const;
  }
  carets(id: number) {
    const { text, advance } = present(this.runs.get(id), 'runs entry');
    return Array.from({ length: text.length + 1 }, (_, index) => index * advance);
  }
}
