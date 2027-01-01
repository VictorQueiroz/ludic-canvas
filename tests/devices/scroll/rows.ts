export const ROWS = 200;
export const ROW_HEIGHT = 100;
/** Red and blue have six levels each, so a color comes back after 36 rows. */
const levels = [40, 80, 120, 160, 200, 240] as const;
export const CYCLE = levels.length ** 2;
const hex = (value = 0) => value.toString(16).padStart(2, '0');
export const rowColor = (index: number): `#${string}` =>
  `#${hex(levels[index % levels.length])}00${hex(levels[Math.floor(index / levels.length) % levels.length])}`;

/** The row of a color, up to whole cycles. */
export function rowOf(red: number, green: number, blue: number) {
  const level = (value: number) => levels.findIndex((each) => Math.abs(each - value) < 16);
  const [low, high] = [level(red), level(blue)];
  return green > 24 || low < 0 || high < 0 ? undefined : high * levels.length + low;
}
