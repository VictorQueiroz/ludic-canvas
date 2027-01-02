// What the comparison draws. Each scene is one picture, described with the drawing calls every renderer has.
import type { Font } from '../../src/gfx/font.ts';
import type { RenderContext, Rgba, TextureResource } from '../../src/platform/contracts.ts';
import type { Treatments } from '../../src/runtime/treatments.ts';

export const size = 200;

/** Images every renderer gets as the same premultiplied bytes. */
export type Pixels = { width: number; height: number; data: Uint8Array };
export type Assets = { photo: TextureResource; font: Font };

const fill = (width: number, height: number, color: (x: number, y: number) => readonly number[]): Pixels => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4);
  return { width, height, data };
};
export const photo = fill(16, 16, (x, y) => {
  const alpha = y < 4 ? 128 : 255;
  return [x * 16, y * 16, (x ^ y) & 1 ? 200 : 40, 255].map((channel, index) =>
    index === 3 ? alpha : Math.round((channel * alpha) / 255),
  );
});
/** A distance field of one round glyph with a hole. Each field unit is four pixels of distance. */
export const atlas = fill(32, 32, (x, y) => {
  const distance = Math.abs(Math.hypot(x - 15.5, y - 15.5) - 8) - 3;
  const value = Math.round(Math.min(1, Math.max(0, 0.5 - distance / 4)) * 255);
  return [value, value, value, 255];
});

/** Where a layer puts its content: an offset, then one scale. */
export type Place = { x: number; y: number; scale: number; opacity: number };
/** Draws in a layer's own coordinates. Renderers without layers get them already placed. */
export type Paint = (context: RenderContext, assets: Assets, at: Pen) => void;
export type Pen = {
  x: (value: number) => number;
  y: (value: number) => number;
  s: (value: number) => number;
  color: (r: number, g: number, b: number, a?: number) => Rgba;
};
export const pen = ({ x, y, scale, opacity }: Place): Pen => ({
  x: (value) => x + value * scale,
  y: (value) => y + value * scale,
  s: (value) => value * scale,
  color: (r, g, b, a = 1) => [r * a * opacity, g * a * opacity, b * a * opacity, a * opacity],
});

export type Spring = { from: number; target: number; response: number; dampingFraction: number };
export type Scene = {
  name: string;
  /** Milliseconds. */
  time?: number;
  place?: Place;
  paint: Paint;
  /** Motion that only the compositor has. Today's renderer is not compared. */
  motion?: { x?: Spring; scroll?: { limit: number; velocity: number } };
};

const whole: [number, number, number, number] = [0, 0, 1, 1];
const treated = (flags: number, radii: Treatments['radii'], across = 0, along = 0): Treatments => ({
  flags: (1 << 12) | flags,
  radii,
  overhang: { left: across, right: across, top: along, bottom: along },
});

const boxes: Paint = (context, _assets, { x, y, s, color }) => {
  context.rect(x(10), y(10), s(50), s(30), color(1, 0, 0));
  context.rect(x(70.5), y(10.25), s(50), s(30), color(0, 1, 0), s(8));
  context.rect(x(130), y(10), s(40), s(40), color(0, 0, 1, 0.5), s(20));
  context.rect(x(150), y(20), s(40), s(40), color(1, 1, 0, 0.5), s(6));
  context.rect(x(10.3), y(50.7), s(0.6), s(40), color(1, 1, 1));
  context.ring(x(20), y(60), s(50), s(40), color(1, 0.5, 0), s(12), s(3));
  context.ring(x(80.5), y(60.5), s(40), s(40), color(0, 1, 1, 0.7), s(20), s(1));
  context.gradient(x(130), y(70), s(50), s(50), color(1, 0, 0), color(0, 0, 1, 0.3), s(10));
  context.arc?.(x(45), y(150), s(25), s(8), color(0.2, 0.9, 0.4), [0, -1, Math.cos(1), Math.sin(1)]);
  context.arc?.(x(110), y(150), s(25), s(8), color(0.9, 0.2, 0.4), [0.6, 0.8, Math.cos(2.6), Math.sin(2.6)]);
};

const pictures: Paint = (context, { photo, font }, { x, y, s, color }) => {
  const white = color(1, 1, 1);
  context.image(photo, x(10), y(10), s(60), s(60), whole, white);
  context.image(photo, x(80.5), y(10.5), s(60), s(40), [0.25, 0.25, 0.75, 1], white, s(12));
  context.image(photo, x(150), y(10), s(40), s(40), whole, color(1, 0.5, 0.5, 0.6), s(20), 0.8, 0.4);
  for (const [index, weight] of [0, 0.15, -0.1].entries()) {
    const left = 10 + index * 45;
    context.glyph(font, x(left), y(90), x(left + 32), y(122), whole, white, s(4), weight);
  }
  // Small text, where the edge spans a whole stroke.
  context.glyph(font, x(150.4), y(90.3), x(162.4), y(102.3), whole, color(0.3, 0.8, 1), s(1.5));
  context.glyph(font, x(10), y(130), x(74), y(194), [0.25, 0.25, 0.75, 0.75], color(1, 0.8, 0.2), s(16));
  // Between two images and beside glyphs again.
  context.image(photo, x(90), y(140), s(50), s(50), [1, 0, 0, 1], white);
};

const lights: Paint = (context, _assets, { x, y, s, color }) => {
  context.glow(x(50), y(50), s(45), s(45), color(1, 0.6, 0.2), 3);
  context.glow(x(150), y(50), s(45), s(25), color(0.2, 0.6, 1), 4, 0.6, 1.5);
  context.glow(x(50), y(140), s(40), s(40), color(0.5, 1, 0.5), 2, 0, 0, true);
  context.line(x(100), y(100), x(190), y(130), s(6), color(1, 1, 1));
  context.line(x(100), y(130), x(190), y(160), s(3), color(1, 0.3, 0.3), s(12), s(20));
  context.line(x(100), y(180), x(190), y(180), s(1), color(0.6, 0.6, 1, 0.8));
};

const surfaces: Paint = (context, _assets, { x, y, s, color }) => {
  const radii = [s(12), s(6), s(0), s(14)] as const;
  const top = color(0.2, 0.5, 1),
    bottom = color(1, 0.4, 0.2, 0.8);
  // A scoop, and three round corners.
  context.surface?.(x(15), y(15), s(70), s(50), top, top, treated(1, radii), 0);
  context.surface?.(x(110), y(15), s(70), s(50), top, bottom, treated(1 << 6, radii), 0);
  // Flares to the sides and along them, with a stroke that leaves out an edge.
  const flared = treated((2 << 4) | (2 << 6), [s(8), s(8), s(10), s(10)], s(10));
  context.surface?.(x(25), y(85), s(60), s(40), top, bottom, flared, 0);
  context.surface?.(x(120), y(85), s(60), s(40), bottom, bottom, treated(1 << 10, radii), s(3));
  const upright = treated((3 << 2) | (3 << 6), [s(8), s(9), s(8), s(9)], 0, s(9));
  context.surface?.(x(25), y(145), s(60), s(40), top, top, upright, 0);
};

const clipped: Paint = (context, { photo }, { x, y, s, color }) => {
  context.setClip([x(20.4), y(20.6), s(60), s(50.5)]);
  context.rect(x(0), y(0), s(200), s(200), color(0.9, 0.9, 0.2));
  context.ring(x(10), y(10), s(60), s(60), color(0.2, 0.2, 0.9), s(30), s(6));
  context.setClip([x(100), y(30), s(50), s(120)]);
  context.image(photo, x(80), y(20), s(100), s(100), whole, color(1, 1, 1));
  context.setClip(undefined);
  context.rect(x(20), y(160), s(160), s(20), color(1, 1, 1), s(10));
};

const one: Paint = (context, _assets, { x, y, s, color }) =>
  context.rect(x(20.5), y(20.5), s(120), s(80), color(0.9, 0.3, 0.6), s(16));

const effects: Paint = (context, _assets, { x, y, s, color }) => {
  const round = treated(0, [s(12), s(12), s(12), s(12)]);
  for (let stripe = 0; stripe < 10; stripe++)
    context.rect(x(stripe * 20), y(0), s(10), s(200), stripe % 2 ? color(1, 0.8, 0.1) : color(0.1, 0.5, 1));
  context.backdrop?.(x(20), y(20), s(90), s(70), round, s(6), color(0, 0, 0)[3]);
  context.surface?.(x(20), y(20), s(90), s(70), color(1, 1, 1, 0.2), color(1, 1, 1, 0.2), round, 0);
  // Over the first one, and up to the edge of the picture.
  context.backdrop?.(
    x(90),
    y(70),
    s(110),
    s(50),
    treated(1, [s(20), s(4), s(0), s(9)]),
    s(2.5),
    color(0, 0, 0, 0.7)[3],
  );
  const dark = color(0.05, 0.05, 0.1);
  context.surface?.(x(10), y(130), s(80), s(60), dark, dark, round, 0);
  context.innerGlow?.(x(10), y(130), s(80), s(60), color(0.3, 0.9, 1), round, [s(20), s(15), s(18), 0.1], 0);
  context.innerGlow?.(x(110), y(130), s(80), s(60), color(1, 0.4, 0.2), round, [s(40), s(60), s(25), 0.25], s(10));
};

const moved: Place = { x: 7.25, y: 11.5, scale: 0.85, opacity: 1 };
const all = { boxes, pictures, lights, surfaces, clipped, effects };
export const scenes: Scene[] = [
  ...Object.entries(all).map(([name, paint]): Scene => ({ name, paint, time: 1234 })),
  // The same through a layer that moves and scales its content.
  ...Object.entries(all).map(([name, paint]): Scene => ({ name: `${name}, placed`, paint, time: 2500, place: moved })),
  { name: 'one faded shape', paint: one, place: { x: 10, y: 10, scale: 1, opacity: 0.4 } },
  {
    name: 'a spring on its way',
    paint: one,
    time: 90,
    motion: { x: { from: -40, target: 50, response: 400, dampingFraction: 0.6 } },
  },
  { name: 'a scroll past its end', paint: boxes, time: 260, motion: { scroll: { limit: 60, velocity: 900 } } },
];
