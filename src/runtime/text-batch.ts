// What a TextBatch draws, and the shaped runs its node keeps for it. The owner sets the content
// outside React: the node repaints, and neither React nor layout runs.
import type { NativeTextProvider, NativeTextRun } from '../platform/contracts.ts';
import type { TextStyle } from '../gfx/font.ts';
import type { HostNode } from './nodes.ts';

export interface BatchRect {
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
}

export interface BatchText {
  x: number;
  y: number;
  /** The row's height, in which the text is centered. */
  height: number;
  text: string;
  color: string;
}

export interface TextBatchContent {
  /** Under the text, in order. */
  rects: readonly BatchRect[];
  texts: readonly BatchText[];
}

/** The content of one TextBatch, kept by its owner for as long as the component lives. */
export class TextBatchHandle {
  #content: TextBatchContent = { rects: [], texts: [] };
  #node: HostNode | undefined;

  get content(): TextBatchContent {
    return this.#content;
  }
  /** Draws `content` at the next frame. */
  set(content: TextBatchContent) {
    this.#content = content;

    this.#node?.repaint();
    this.#node?.ctx.invalidate();
  }
  /** @internal */
  attach(node: HostNode) {
    if (this.#node && this.#node !== node && !this.#node.destroyed) throw new Error('TextBatchHandle already mounted');
    this.#node = node;
  }
  /** @internal */
  detach(node: HostNode) {
    if (this.#node === node) this.#node = undefined;
  }
}

/** The runs the last paint used: a paint shapes the texts that changed and releases those gone. */
export class BatchRuns {
  resolvedTextStyle?: TextStyle;
  /** An outgoing batch can outlive its handle's attachment. */
  shown?: TextBatchContent;
  owned = false;
  #runs = new Map<string, NativeTextRun>();
  #style: TextStyle | undefined;
  #weight = 0;

  shape(texts: readonly BatchText[], provider: NativeTextProvider, style: TextStyle, weight: number) {
    const before = this.#runs;
    const same = this.#style === style && this.#weight === weight;
    const runs = new Map<string, NativeTextRun>();
    try {
      for (const { text } of texts) {
        if (runs.has(text)) continue;
        runs.set(text, (same && before.get(text)) || provider.shape(text, style, Infinity, weight, false));
      }
    } catch (error) {
      for (const [text, run] of runs) if (before.get(text) !== run) provider.release(run.id);
      throw error;
    }
    for (const [text, run] of before) if (runs.get(text) !== run) provider.release(run.id);
    this.#runs = runs;
    this.#style = style;
    this.#weight = weight;
    return runs;
  }

  release(provider: NativeTextProvider | undefined) {
    for (const run of this.#runs.values()) provider?.release(run.id);
    this.#runs.clear();
    this.shown = undefined;
  }
}
