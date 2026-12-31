import type { Page } from '@playwright/test';
import { inflateSync } from 'node:zlib';
import { present } from '../../src/present.ts';

/** Browser screenshots use non-interlaced, 8-bit RGB/RGBA PNGs. Decode in Node
 * so reading pixels does not add another browser/GPU operation to the check. */
export function decodeScreenshot(png: Buffer) {
  if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    throw new Error('Expected a PNG screenshot');
  let width = 0,
    height = 0,
    channels = 0;
  const chunks: Buffer[] = [];
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 2 ? 3 : data[9] === 6 ? 4 : 0;
      if (data[8] !== 8 || !channels || data[10] !== 0 || data[11] !== 0 || data[12] !== 0)
        throw new Error('Unsupported screenshot PNG format');
    } else if (type === 'IDAT') chunks.push(data);
    offset += length + 12;
  }
  if (!width || !height || !channels) throw new Error('Missing screenshot dimensions');
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw new Error('Incomplete screenshot PNG');
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = present(raw[y * (stride + 1)], 'raw entry');
    if (filter > 4) throw new Error('Unsupported screenshot row filter');
    for (let x = 0; x < stride; x++) {
      const index = y * stride + x;
      const left = x >= channels ? present(pixels[index - channels], 'pixels entry') : 0;
      const above = y ? present(pixels[index - stride], 'pixels entry') : 0;
      const corner = y && x >= channels ? present(pixels[index - stride - channels], 'pixels entry') : 0;
      const p = left + above - corner;
      const a = Math.abs(p - left),
        b = Math.abs(p - above),
        c = Math.abs(p - corner);
      const prediction =
        filter === 1
          ? left
          : filter === 2
            ? above
            : filter === 3
              ? Math.floor((left + above) / 2)
              : filter === 4
                ? a <= b && a <= c
                  ? left
                  : b <= c
                    ? above
                    : corner
                : 0;
      pixels[index] = (present(raw[y * (stride + 1) + x + 1], 'raw entry') + prediction) & 255;
    }
  }
  return { width, height, channels, pixels };
}

/** Sample the browser's composite, including DOM tiles and canvas stacking. */
export async function renderedColors(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
  colors: readonly (readonly number[])[],
) {
  const png = await page.screenshot({ clip, scale: 'css' });
  return screenshotColors(decodeScreenshot(png), colors);
}

/** Count only the target's CSS pixels when a viewport capture doubles as evidence. */
export function screenshotColors(
  { width, height, channels, pixels }: ReturnType<typeof decodeScreenshot>,
  colors: readonly (readonly number[])[],
  clip?: { x: number; y: number; width: number; height: number },
) {
  const box = clip ?? { x: 0, y: 0, width, height };
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  // Count centers in [left, right) × [top, bottom). Use the same rule for
  // both edges, tolerating a few units of roundoff at viewport scale.
  const tolerance = 4 * Number.EPSILON * Math.max(width, height);
  const edge = (position: number) => Math.ceil(position - 0.5 - tolerance);
  const x = edge(box.x);
  const y = edge(box.y);
  const w = edge(right) - x;
  const h = edge(bottom) - y;
  if (!(
    box.x >= -tolerance &&
    box.y >= -tolerance &&
    right <= width + tolerance &&
    bottom <= height + tolerance &&
    w > 0 &&
    h > 0
  ))
    throw new Error('Expected the full sample inside the screenshot');
  const counts = colors.map(() => 0);
  let light = 0;
  for (let row = y; row < y + h; row++) {
    const start = (row * width + x) * channels;
    for (let i = start; i < start + w * channels; i += channels) {
      for (const [index, color] of colors.entries())
        if (color.every((value, channel) => Math.abs(value - present(pixels[i + channel], 'pixels entry')) <= 3))
          counts[index] = present(counts[index], 'counts entry') + 1;
      if (
        present(pixels[i], 'pixels entry') > 170 &&
        present(pixels[i + 1], 'pixels entry') > 170 &&
        present(pixels[i + 2], 'pixels entry') > 150
      )
        light++;
    }
  }
  return { counts, light, pixels: w * h };
}
