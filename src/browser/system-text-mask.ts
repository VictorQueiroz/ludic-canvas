/** Fixed logical box for a browser system-font paragraph. Dimensions are in CSS pixels. */
export interface SystemTextMaskOptions {
  /** Logical width, 1–8192 pixels. */
  width: number;
  /** System font size, 1–1024 pixels. */
  fontSize: number;
  /** One to 256 lines, at most 8192 pixels in total. */
  maxLines: number;
  /** Line height in pixels, at least the font size. Defaults to 1.38 times fontSize. */
  lineHeight?: number;
  bold?: boolean;
  /** Requested pixels per CSS pixel. Defaults to one. */
  pixelRatio?: number;
}

/** Caller-owned white alpha mask, ready for createLiveImage and Image tint. */
export interface SystemTextMask {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  lineCount: number;
  truncated: boolean;
}

// Probe exponentially before bisecting so a narrow column never repeatedly
// shapes the whole remaining paragraph. Fit one oversized cluster by itself.
function fit(ctx: CanvasRenderingContext2D, text: string, offsets: number[], start: number, width: number) {
  const fits = (end: number) => ctx.measureText(text.slice(offsets[start], offsets[end])).width <= width;
  const last = offsets.length - 1;
  let low = start + 1;
  let high = start + 2;
  while (high <= last && fits(high)) {
    low = high;
    high += high - start;
  }
  high = Math.min(high, last + 1);
  while (high > low + 1) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return low;
}

/**
 * Rasterize up to 8192 UTF-16 units with browser system fonts and Intl.Segmenter.
 * No root registration, shared cache or changes to the default atlas path.
 * Wraps at grapheme boundaries, clips to maxLines and caps each bitmap edge at 1024 pixels.
 */
export function createSystemTextMask(text: string, options: SystemTextMaskOptions): SystemTextMask {
  const { width, fontSize, maxLines, lineHeight = fontSize * 1.38, pixelRatio = 1 } = options;
  const height = Math.ceil(maxLines * lineHeight);
  if (
    text.length > 8192 ||
    !Number.isInteger(maxLines) ||
    maxLines < 1 ||
    maxLines > 256 ||
    ![width, fontSize, lineHeight, pixelRatio].every((v) => Number.isFinite(v) && v > 0) ||
    width < 1 ||
    width > 8192 ||
    fontSize < 1 ||
    fontSize > 1024 ||
    lineHeight < fontSize ||
    height > 8192
  )
    throw new RangeError('Invalid system text mask dimensions or paragraph length');
  const ratio = Math.min(pixelRatio, 1024 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(1024, Math.max(1, Math.ceil(width * ratio)));
  canvas.height = Math.min(1024, Math.max(1, Math.ceil(height * ratio)));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to allocate system text mask');
  ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  ctx.font = `${options.bold ? 600 : 400} ${fontSize}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let lineCount = 0;
  let truncated = false;
  paragraphs: for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    const offsets = [0];
    for (const { index, segment } of graphemes.segment(paragraph)) offsets.push(index + segment.length);
    let start = 0;
    do {
      if (lineCount === maxLines) {
        truncated = true;
        break paragraphs;
      }
      if (paragraph) {
        const end = fit(ctx, paragraph, offsets, start, width);
        ctx.fillText(paragraph.slice(offsets[start], offsets[end]), 0, (lineCount + 0.5) * lineHeight, width);
        start = end;
      }
      lineCount++;
    } while (start < offsets.length - 1);
  }
  // Preserve coverage only, even when the platform chose a color emoji face.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'source-over';
  return { canvas, width, height, lineCount, truncated };
}
