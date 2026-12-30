/** Both portable roots and direct native uploads accept tightly packed top-down RGBA. */
export function checkPixels(pixels: Uint8Array, width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !(pixels instanceof Uint8Array) ||
    pixels.length !== width * height * 4
  )
    throw new Error('Invalid RGBA dimensions');
}
