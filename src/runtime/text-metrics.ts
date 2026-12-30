import type { TextStyle } from '../gfx/font.ts';
import type { RuntimeContext } from './nodes.ts';
import type { TextVisualStyle } from './types.ts';

/** The text style properties that change single-line metrics. */
export type TextMeasureStyle = Pick<
  TextVisualStyle,
  'fontFamily' | 'fontSize' | 'fontKerning' | 'letterSpacing' | 'lineHeight' | 'weight'
>;

/** One line of text: its size, and the x of the caret before each UTF-16 index (length + 1 entries). */
export interface TextMetrics {
  width: number;
  height: number;
  offsets: number[];
}

function resolve(ctx: RuntimeContext, style: TextMeasureStyle): TextStyle {
  return {
    font: style.fontFamily ?? (ctx.nativeText ? '' : ctx.fonts.defaultName),
    size: (style.fontSize ?? 16) * ctx.textScale,
    kerning: style.fontKerning !== 'none',
    lineHeight: style.lineHeight ?? 1,
    tracking: style.letterSpacing ?? 0,
    align: 'left',
    upper: false,
    rich: false,
    ellipsis: false,
  };
}

/**
 * Measures unwrapped text the way a Text node with the same style lays it out, so a text field can
 * place its caret and map a pointer to a character. Native text providers report each caret stop;
 * the font book measures prefixes.
 */
export function measureText(ctx: RuntimeContext, text: string, style: TextMeasureStyle = {}): TextMetrics {
  const resolved = resolve(ctx, style);
  if (ctx.nativeText) {
    const run = ctx.nativeText.shape(text, resolved, Infinity, style.weight ?? 0, true);
    try {
      return { width: run.width, height: run.height, offsets: ctx.nativeText.carets(run.id) };
    } finally {
      ctx.nativeText.release(run.id);
    }
  }
  const offsets = new Array<number>(text.length + 1).fill(0);
  const whole = ctx.fonts.shape(text, resolved);
  for (let index = 1; index < text.length; index++)
    offsets[index] = ctx.fonts.shape(text.slice(0, index), resolved).width;
  offsets[text.length] = whole.width;
  return { width: whole.width, height: whole.height, offsets };
}
