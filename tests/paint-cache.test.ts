import { RangeWriter, RangeReader } from '../src/runtime/engine/ranges.ts';
import { FixedText } from './support/fixed-text.ts';
import { describe, expect, it, vi } from 'vitest';
import { Font, FontBook } from '../src/gfx/font.ts';
import { RetainedLayerDecoder } from '../src/platform/layer-decoder.ts';
import { DRAW_COMMAND_STRIDE as stride, DrawOp } from '../src/platform/draw-ops.ts';
import { RecordingRenderer } from '../src/platform/commands.ts';
import type { TextureResource } from '../src/platform/contracts.ts';
import { AnimatedValue } from '../src/runtime/motion/animated-value.ts';
import { AnimatedValueSystem } from '../src/runtime/motion/values.ts';
import { HostNode, type RuntimeContext, type Box } from '../src/runtime/nodes.ts';
import { Painter, type PaintFrame } from '../src/runtime/paint.ts';
import { TextBatchHandle } from '../src/runtime/text-batch.ts';
import type { AnyProps, HostType } from '../src/runtime/types.ts';
import { present } from '../src/present.ts';
import { last, nth } from './support/narrow.ts';
import { defaultMetrics } from './support/json.ts';

const metrics = defaultMetrics();
const texture = (handle: string): TextureResource => ({ width: 8, height: 8, bytes: 256, handle });
/** The draws that can show, each with the clip it is under. */
function drawn(commands: number[]) {
  const draws: number[][] = [];
  let clip: number[] = [];
  for (let at = 0; at < commands.length; at += stride) {
    const command = commands.slice(at, at + stride);
    if (command[0] === DrawOp.Clip) clip = command[1] ? command.slice(2, 6) : [];
    else if (!clip.length || (nth(clip, 2) > 0 && nth(clip, 3) > 0)) draws.push([...command, ...clip]);
  }
  return draws;
}
/** A moved coordinate can differ in its last 32-bit digit. */
const round = (values: readonly number[]) => values.map((value) => Math.round(value * 1e3) / 1e3 + 0);
/** Moving a box can round its last digits differently from placing it. */
const edges = ({ x, y, w, h }: Box) => [x, y, w, h].map((value) => Math.round(value * 1e6) / 1e6 + 0);
const bounds = ({ abs }: HostNode) => edges(abs);
/** An empty clip hides its node wherever it is. */
const shownClip = ({ clip }: HostNode) => (clip && (clip.w <= 0 || clip.h <= 0) ? 'empty' : clip && edges(clip));
/** Without a cache every paint walks everything. A direct surface has no recording to copy from. */
function surface(cached: boolean | 'direct' = true, version: 1 | 2 = 1) {
  const painter = new Painter(),
    batch = new RecordingRenderer({ version });
  if (cached !== true) Object.defineProperty(batch, 'recording', { value: undefined });
  const fonts = new FontBook();
  fonts.add(
    new Font('default', 0, metrics, { ...texture('atlas'), width: metrics.atlas.width, height: metrics.atlas.height }),
  );
  const ctx: RuntimeContext = {
    fonts,
    layout: new Proxy({}, { get: () => () => 0 }) as RuntimeContext['layout'],
    textScale: 1,
    invalidate() {},
    scheduler: { now: () => 0 } as RuntimeContext['scheduler'],
  };
  const get = vi.fn((_id: string, _w?: number, _h?: number): TextureResource | undefined => texture('image'));
  const image = texture('image');
  get.mockReturnValue(image);
  const frame: PaintFrame = {
    fonts,
    batch,
    textures: { get },
    dpr: 1,
    now: 0,
    time: 0,
    dt: 1 / 60,
    textColor: '#ffffff',
    emphasisColor: '#00ff00',
    focusRing: '#ff0000',
    reducedMotion: false,
  };
  function add(
    parent?: HostNode,
    props: AnyProps = {},
    box: Box = { x: 0, y: 0, w: 100, h: 24 },
    type: HostType = 'view',
  ) {
    const node = new HostNode(type, props, ctx);
    node.box = box;
    parent?.append(node);
    return node;
  }
  const root = add(undefined, {}, { x: 0, y: 0, w: 400, h: 300 });
  function paint(now = frame.now + 16) {
    frame.now = now;
    frame.time = now / 1000;
    if (!cached) painter.invalidateRecording();
    batch.begin(400, 300, frame.time);
    try {
      painter.paint(root, frame);
    } finally {
      batch.end();
    }
    return {
      commands: [...batch.frame.commands],
      resources: batch.frame.resources,
      quads: batch.submittedQuads,
      visible: painter.visible.map((n) => [n.id, bounds(n), shownClip(n), n.paintedOpacity, n.paintedScrollY]),
      hits: painter.hitList.map((n) => n.id),
    };
  }
  return { batch, root, frame, painter, add, paint, get };
}
const button = (color = '#ff0000'): AnyProps => ({ onPress() {}, focusable: true, style: { background: color } });
it('reuses equivalent props and rebases descendants across shifted sibling records', () => {
  const { add, root, paint, painter } = surface();
  const a = add(root, button()),
    b = add(root, button()),
    c = add(b, button());
  const first = paint();
  b.update(button());
  expect(paint()).toEqual(first);
  expect(painter.walked).toBe(1);
  a.update({ style: { background: '#ffffff', borderWidth: 1, borderColor: '#777777' } });
  paint();
  expect(painter.walked).toBe(2);
  b.update(button('#444444'));
  const next = paint();
  expect(painter.walked).toBe(2);
  expect(next.hits).toEqual([b.id, c.id]);
  expect(next.quads).toBe(4);
});
it('revalidates image identity and readiness once per request', () => {
  const { add, root, get, paint, painter } = surface();
  const parent = add(root, button());
  add(parent, button());
  add(parent, { src: 'icon' }, undefined, 'image');
  get.mockReturnValue(undefined);
  const first = paint();
  expect(paint()).toEqual(first);
  expect(painter.walked).toBe(1);
  const now = texture('new');
  get.mockReturnValue(now);
  expect(paint().resources[0]).toBe(now);
  const replacement = { ...texture('new'), mask: true };
  get.mockReturnValue(replacement);
  expect(paint().resources[0]).toBe(replacement);
  expect(paint().commands.at(-8)).toBe(-1);
  expect(get).toHaveBeenCalledTimes(5);
});
it('discards a paint that threw even if end submitted partial commands', () => {
  const { add, root, get, paint, painter } = surface();
  add(root, button());
  add(root, { src: 'broken' }, undefined, 'image');
  const expected = paint();
  get.mockImplementationOnce(() => {
    throw new Error('lost image');
  });
  expect(() => paint()).toThrow('lost image');
  expect(paint()).toEqual(expected);
  expect(painter.walked).toBe(3);
});
it('requires contiguous successful submissions and honors declined replay', () => {
  const { add, root, batch, paint, painter } = surface();
  add(root, button());
  const expected = paint();
  vi.spyOn(batch, 'submit').mockImplementationOnce(() => {
    throw new Error('refused');
  });
  expect(() => paint()).toThrow('refused');
  expect(paint()).toEqual(expected);
  expect(painter.walked).toBe(2);
  const replay = vi.spyOn(batch.recording, 'replay').mockReturnValueOnce(false);
  expect(paint()).toEqual(expected);
  expect(replay).toHaveBeenCalled();
  expect(painter.walked).toBe(2);
});

function table(cached: boolean, layer = false) {
  const s = surface(cached, layer ? 2 : 1);
  const chrome = s.add(s.root, button());
  s.add(chrome, button());
  const panel = layer ? s.add(s.root, { layer }, { x: 0, y: 0, w: 200, h: 100 }) : s.root;
  const scroll = s.add(panel, { style: { overflow: 'scroll' } }, { x: 0, y: 0, w: 200, h: 100 });
  scroll.contentHeight = 300;
  const rows = Array.from({ length: 6 }, (_, i) => {
    const row = s.add(scroll, button(), { x: 0, y: 20 * i, w: 200, h: 20 });
    const cell = s.add(row, button('#00ff00'), { x: 80, y: 0, w: 100, h: 20 });
    return { row, cell };
  });
  return { ...s, chrome, panel, scroll, rows };
}

it('matches inline commands, resource slots, visible bounds and hits through retained placement and demotion', () => {
  function scene(version: 1 | 2) {
    const s = surface(version === 2, version);
    const decoder = new RetainedLayerDecoder();
    const group = s.add(s.root, {}, { x: 10, y: 20, w: 200, h: 160 });
    const nested = s.add(
      group,
      { layer: true, style: { background: '#fff', borderColor: '#00ff00', borderWidth: 2 } },
      { x: 12, y: 18, w: 120, h: 100 },
    );
    s.add(nested, { children: 'Hi', style: { fontSize: 14 } }, undefined, 'text');
    s.add(nested, { src: 'image', style: { fit: 'contain' } }, { x: 12, y: 30, w: 70, h: 40 }, 'image');
    s.add(nested, { from: [0, 0], to: [40, 20] }, undefined, 'line');
    s.add(nested, button(), { x: 8, y: 62, w: 30, h: 16 });
    return (layer: boolean, x: number) => {
      group.update({
        layer,
        style: { translateX: x, scale: 1.25, opacity: 0.75, overflow: 'hidden', background: ['#fff', '#000'] },
      });
      const { visible, hits } = s.paint();
      const { commands, resources } = decoder.decode(s.batch.frame);
      const stack: [number, number][] = [[0, 0]];
      const absolute: number[] = [];
      for (let i = 0; i < commands.length; i += stride) {
        const op = nth(commands, i),
          [dx, dy] = last(stack);
        if (op === DrawOp.LayerOpen) stack.push([dx + nth(commands, i + 2), dy + nth(commands, i + 3)]);
        else if (op === DrawOp.LayerClose) stack.pop();
        else {
          const row = [...commands.slice(i, i + stride)];
          if (op !== DrawOp.Clip || row[1]) {
            const at = op === DrawOp.Clip ? 2 : 1;
            row[at] = nth(row, at) + dx;
            row[at + 1] = nth(row, at + 1) + dy;
            if (op === DrawOp.Line) {
              row[3] = nth(row, 3) + dx;
              row[4] = nth(row, 4) + dy;
            }
          }
          absolute.push(...row);
        }
      }
      return { visible, hits, resources: resources.map((r) => r.handle), absolute };
    };
  }
  const retained = scene(2),
    inline = scene(1);
  for (const [layer, x] of [
    [true, 1],
    [true, 1],
    [true, 21],
    [false, 21],
    [true, 12],
  ] as const) {
    const expected = inline(layer, x);
    expect(retained(layer, x)).toEqual({
      ...expected,
      absolute: expected.absolute.map((v): unknown => expect.closeTo(v, 4)),
    });
  }
});

describe.each([
  ['recording', true],
  ['drawing directly', 'direct'],
] as const)('content outside its clip, %s', (_name, cached) => {
  /** A 200 x 100 region of sections with text, overflowing children and clipped boxes. */
  function page(walked: typeof cached | false) {
    const at = surface(walked);
    const region = at.add(at.root, { style: { overflow: 'hidden' } }, { x: 10, y: 10, w: 200, h: 100 });
    const content = at.add(region, {}, { x: 0, y: 0, w: 200, h: 4000 });
    const sections = Array.from({ length: 40 }, (_, i) => {
      const section = at.add(content, button(), { x: 0, y: i * 100, w: 200, h: 60 });
      const style = i % 3 ? {} : { shadow: true };
      const text = { children: `Section ${i} with some words`, style: { fontSize: 12, color: '#ffffff', ...style } };
      at.add(section, text, { x: 4, y: 4, w: 100, h: 14 }, 'text');
      const box = at.add(
        section,
        {
          style: {
            overflow: i % 2 ? 'hidden' : 'visible',
            ...(i % 5 ? {} : { glow: { color: '#ff0000', spread: 30 } }),
          },
        },
        { x: 4, y: 30, w: 80, h: 20 },
      );
      at.add(box, { ...button(), style: { background: '#00ff00' } }, { x: 0, y: i % 4 ? 4 : 60, w: 40, h: 12 });
      at.add(box, { src: 'image' }, { x: 50, y: 0, w: 12, h: 12 }, 'image');
      return { section, text };
    });
    return { ...at, content, sections };
  }
  it('moves without being walked, and draws, hits and measures as if it were', () => {
    const a = page(cached),
      b = page(false);
    const index = (nodes: HostNode[], root: HostNode) => {
      const order = new Map<HostNode, number>();
      const visit = (node: HostNode) => {
        order.set(node, order.size);
        for (const child of node.children) if (child instanceof HostNode) visit(child);
      };
      visit(root);
      return nodes.map((node) => [order.get(node), bounds(node), shownClip(node)]);
    };
    const compare = () => {
      // A glow stores the id of its node.
      const draws = (from: number[]) =>
        drawn(from).map((command) => (command[0] === DrawOp.Glow ? command.slice(0, 9) : command));
      expect(draws(a.paint().commands)).toEqual(draws(b.paint().commands));
      const [seen, expected] = [index(a.painter.visible, a.root), index(b.painter.visible, b.root)];
      expect(seen).toEqual(expected);
      expect(index(a.painter.hitList, a.root).map(([id]) => id)).toEqual(
        index(b.painter.hitList, b.root).map(([id]) => id),
      );
      return b.painter.walked;
    };
    compare();
    for (const y of [0, -13, -13, -57.5, -103, -640, -652, -640, -3950, -10, 0]) {
      for (const { content } of [a, b]) content.update({ style: { translateY: y } });
      compare();
    }
    for (const { content } of [a, b]) content.update({ style: { translateY: -6 } });
    expect(compare()).toBe(203);
    // The sections on screen, those within a glow of it and their parents.
    expect(a.painter.walked).toBeLessThan(30);
    // A change far away is drawn once it is reached.
    for (const { sections } of [a, b]) {
      const { section, text } = nth(sections, 30);
      const node = present(section.children[0]);
      if (node instanceof HostNode) node.update({ ...text, children: 'Changed while away' });
    }
    compare();
    for (const { content } of [a, b]) content.update({ style: { translateY: -3000 } });
    compare();
  });
});

describe.each([
  [1, false],
  [1.25, false],
  [2, false],
  [2, true],
] as const)('rows with text, images and clipped cells at a pixel ratio of %d (in a layer: %s)', (dpr, layer) => {
  function list(cached: boolean) {
    const s = surface(cached, layer ? 2 : 1);
    s.frame.dpr = dpr;
    const panel = s.add(s.root, { layer }, { x: 13, y: 7, w: 220, h: 200 });
    const scroll = s.add(panel, { style: { overflow: 'scroll' } }, { x: 0, y: 0, w: 200, h: 150 });
    scroll.contentHeight = 1000;
    const labels = Array.from({ length: 50 }, (_, i) => {
      const row = s.add(
        scroll,
        { ...button(), hoverStyle: { background: '#222222' } },
        { x: 0, y: i * 20.4, w: 200, h: 20 },
      );
      const cell = s.add(row, { style: { overflow: 'hidden' } }, { x: 20, y: 2, w: 60, h: 16 });
      s.add(row, { src: 'image' }, { x: 2, y: 2, w: 12, h: 12 }, 'image');
      const style = { fontSize: 11, color: '#ffffff', shadow: i % 7 === 0 };
      return s.add(cell, { children: `Row number ${i}`, style }, { x: 0, y: 0, w: 120, h: 14 }, 'text');
    });
    const decoder = new RetainedLayerDecoder();
    return (y: number, change?: number) => {
      scroll.scrollY = y;
      if (change !== undefined) nth(labels, change).update({ children: 'Changed', style: { fontSize: 11 } });
      const { visible, hits } = s.paint();
      const { commands } = decoder.decode(s.batch.frame);
      return {
        walked: s.painter.walked,
        frame: {
          commands: drawn([...commands]).map(round),
          visible,
          hits,
          boxes: s.painter.visible.map(({ layerBox }) => layerBox && round([layerBox.x, layerBox.y])),
        },
      };
    };
  }
  it('are copied while they scroll by whole device pixels', () => {
    const copied = list(true),
      full = list(false);
    const compare = (y: number, change?: number) => {
      const { walked, frame } = copied(y, change);
      expect(frame).toEqual(full(y, change).frame);
      return walked;
    };
    compare(0);
    const step = dpr === 1.25 ? 0.8 : 1 / dpr;
    for (let i = 1; i < 60; i++) {
      // The root, the panel and its region, and the four nodes of each row that crosses an edge.
      expect(compare(i * step * 3)).toBeLessThanOrEqual(3 + 4 * 6);
    }
    compare(60 * step * 3, 10);
    expect(compare(60 * step * 3 + step)).toBeLessThanOrEqual(3 + 4 * 6);
    // Text and edges land on different parts of a pixel after any other distance.
    expect(compare(60 * step * 3 + step * 1.3)).toBeGreaterThan(3 + 4 * 6);
  });
});

it('copies a resting scroll region with what is around it, and paints it when anything it shows changes', () => {
  const a = table(true),
    b = table(false);
  const paint = () => {
    const actual = a.paint();
    expect(actual).toEqual(b.paint());
    return a.painter.walked;
  };
  const chrome = (color: string) => {
    for (const s of [a, b]) s.chrome.update(button(color));
  };
  paint();
  // The thumb is still visible and fades after a rest.
  chrome('#111111');
  expect(paint()).toBeGreaterThan(2);
  for (const s of [a, b]) s.frame.now += 5000;
  paint();
  chrome('#222222');
  expect(paint()).toBe(2);
  for (const change of [
    (s: typeof a) => (s.scroll.scrollY = 30),
    (s: typeof a) => (s.scroll.overscrollY = 4),
    (s: typeof a) => (s.scroll.contentHeight = 400),
  ]) {
    for (const s of [a, b]) s.frame.now += 5000;
    paint();
    expect(paint()).toBe(1);
    for (const s of [a, b]) change(s);
    expect(paint()).toBeGreaterThan(1);
  }
});

it('walks only the glows that follow the pointer when it moves', () => {
  const { add, root, batch, frame, paint, painter } = surface();
  const innerGlow = vi.fn();
  Object.assign(batch, { innerGlow });
  const glow = { color: '#ff0000', sigma: 4, floor: 0 };
  for (let i = 0; i < 5; i++) add(add(root, button()), button());
  add(root, { style: { innerGlow: { ...glow, x: 1, y: 1 } } });
  add(root, { style: { innerGlow: { ...glow, followPointer: true } } });
  paint();
  innerGlow.mockClear();
  frame.pointer = [30, 40];
  paint();
  expect(painter.walked).toBe(2);
  expect(innerGlow).toHaveBeenCalledOnce();
  expect(innerGlow.mock.lastCall?.[6]).toEqual([30, 40, 4, 0]);
});

it('leaves out native text, batched text and lines outside the clip, but keeps their runs', () => {
  const { add, root, paint } = surface(false);
  const provider = new FixedText();
  root.ctx.nativeText = provider;
  const region = add(root, { style: { overflow: 'hidden' } }, { x: 0, y: 0, w: 200, h: 80 });
  const content = add(region, {}, { x: 0, y: 0, w: 200, h: 1000 });
  for (let i = 0; i < 10; i++) {
    const y = i * 100;
    add(content, { children: 'Row ' + i, style: { fontSize: 10, shadow: true } }, { x: 0, y, w: 100, h: 10 }, 'text');
    add(content, { from: [0, y + 50], to: [100, y + 60], width: 4 }, undefined, 'line');
  }
  const batch = new TextBatchHandle();
  batch.set({
    rects: Array.from({ length: 10 }, (_, i) => ({ x: 0, y: i * 100, width: 9, height: 9, color: '#ff0000' })),
    texts: Array.from({ length: 10 }, (_, i) => ({ x: 0, y: i * 100, height: 9, text: 'Cell ' + i, color: '#ff0000' })),
  });
  add(content, { batch, style: { fontSize: 10 } }, { x: 0, y: 0, w: 200, h: 1000 }, 'texts');
  const count = () => {
    const { commands } = paint();
    const ops = commands.filter((_, i) => i % stride === 0);
    return [DrawOp.TextRun, DrawOp.Line, DrawOp.Rect].map((op) => ops.filter((value) => value === op).length);
  };
  // One label with its shadow and one cell, one line and one cell background.
  expect(count()).toEqual([3, 1, 1]);
  const runs = provider.runs.size;
  expect(runs).toBe(20);
  // Glyphs can reach past their lines, so text just outside either edge is still drawn.
  content.update({ style: { translateY: -515 } });
  expect(count()).toEqual([6, 1, 0]);
  expect(provider.runs.size).toBe(runs);
});

it('keeps native text whose negative spacing can reach back into the clip', () => {
  const { add, root, paint } = surface(false);
  root.ctx.nativeText = new FixedText();
  const region = add(root, { style: { overflow: 'hidden' } }, { x: 0, y: 0, w: 100, h: 80 });
  const runs = (letterSpacing: number) => {
    const style = { fontSize: 10, letterSpacing };
    const text = add(region, { children: 'Hello World', style }, { x: 150, y: 0, w: 200, h: 10 }, 'text');
    const batch = new TextBatchHandle();
    batch.set({ rects: [], texts: [{ x: 150, y: 0, height: 9, text: 'Hello World', color: '#ff0000' }] });
    const cells = add(region, { batch, style }, { x: 0, y: 0, w: 200, h: 80 }, 'texts');
    const count = paint().commands.filter((op, i) => i % stride === 0 && op === DrawOp.TextRun).length;
    for (const node of [text, cells]) region.remove(node);
    return count;
  };
  expect(runs(0)).toBe(0);
  expect(runs(-1)).toBe(2);
});

it('keeps batch rectangles that rounding moves into the clip', () => {
  const { add, root, paint } = surface(false);
  root.ctx.nativeText = new FixedText();
  const region = add(root, { style: { overflow: 'hidden' } }, { x: 0, y: 0, w: 100, h: 80 });
  const batch = new TextBatchHandle();
  // Drawn one pixel wide at zero, although the authored one ends 3.9 pixels before the clip.
  const rect = { y: 0, width: 0.1, height: 2, color: '#ff0000' };
  batch.set({
    rects: [
      { ...rect, x: -0.49 },
      { ...rect, x: -2 },
    ],
    texts: [],
  });
  // Scaled about its center, so its origin stays at zero.
  add(region, { batch, style: { scale: 10, fontSize: 10 } }, { x: 45, y: 36, w: 10, h: 8 }, 'texts');
  expect(paint().commands.filter((op, i) => i % stride === 0 && op === DrawOp.Rect)).toHaveLength(1);
});

it('places a layer again when the hidden box around it moves', () => {
  const [moved, full] = [true, false].map((cached) => {
    const s = surface(cached, 2);
    const region = s.add(s.root, { style: { overflow: 'hidden' } }, { x: 0, y: 0, w: 200, h: 100 });
    const content = s.add(region, {}, { x: 0, y: 0, w: 200, h: 1000 });
    const box = s.add(content, { style: { overflow: 'hidden' } }, { x: 0, y: 500, w: 100, h: 50 });
    const layer = s.add(box, { layer: true, style: { scaleX: 2 } }, { x: 10, y: 10, w: 40, h: 20 });
    const inner = s.add(layer, button(), { x: 5, y: 5, w: 10, h: 10 });
    return (translateY: number) => {
      content.update({ style: { translateY } });
      s.paint();
      return [bounds(layer), bounds(inner), layer.layerMatrix];
    };
  });
  for (const y of [0, -20, -45]) expect(moved?.(y)).toEqual(full?.(y));
});

it.each([
  ['right', -400],
  ['center', -200],
  ['left', 20],
] as const)('draws %s-aligned text that shows although its box starts at %d', (textAlign, x) => {
  for (const op of [DrawOp.Glyph, DrawOp.TextRun]) {
    const { add, root, paint } = surface();
    if (op === DrawOp.TextRun) root.ctx.nativeText = new FixedText();
    const region = add(root, { style: { overflow: 'hidden' } }, { x: 0, y: 0, w: 100, h: 24 });
    const text = add(
      region,
      { children: 'Hello', style: { fontSize: 14, textAlign } },
      { x, y: 0, w: 500, h: 20 },
      'text',
    );
    const drawn = () => paint().commands.filter((value, i) => i % stride === 0 && value === op).length;
    expect(drawn()).toBeGreaterThan(0);
    text.box = { ...text.box, x: 700 };
    text.repaint();
    expect(drawn()).toBe(0);
  }
});

it('draws glyphs that negative spacing carries back into the clip', () => {
  const { add, root, paint } = surface();
  const region = add(root, { style: { overflow: 'hidden' } }, { x: 0, y: 0, w: 100, h: 100 });
  const style = { fontSize: 14, letterSpacing: -1 } as const;
  const text = add(region, { children: 'Hello World', style }, { x: 150, y: 10, w: 200, h: 20 }, 'text');
  const glyphs = () => paint().commands.filter((op, i) => i % stride === 0 && op === DrawOp.Glyph).length;
  expect(glyphs()).toBeGreaterThan(0);
  text.box = { ...text.box, x: 400 };
  text.repaint();
  expect(glyphs()).toBe(0);
});

it('draws the background of a span that reaches into the clip from text outside it', () => {
  const { add, root, paint } = surface();
  const region = add(root, { style: { overflow: 'hidden' } }, { x: 0, y: 0, w: 200, h: 100 });
  const spans = [{ start: 0, end: 5, style: { background: '#ff0000', paddingY: 80 } }];
  const text = add(
    region,
    { children: 'Hello', spans, style: { fontSize: 14 } },
    { x: 0, y: 150, w: 200, h: 20 },
    'text',
  );
  const rects = () => paint().commands.filter((op, i) => i % stride === 0 && op === DrawOp.Rect).length;
  expect(rects()).toBe(1);
  text.box = { ...text.box, y: 300 };
  text.repaint();
  expect(rects()).toBe(0);
});

it('moves only fully contained rows, keeps chrome and updates descendant hit geometry', () => {
  const a = table(true),
    b = table(false);
  const moved = vi.spyOn(a.batch.recording, 'replayMoved');
  for (const y of [0, 20, 40]) {
    a.scroll.scrollY = b.scroll.scrollY = y;
    expect(a.paint()).toEqual(b.paint());
    if (y === 20) {
      expect(moved).toHaveBeenCalledTimes(4);
      expect(a.painter.walked).toBe(6);
      expect(nth(a.rows, 2).cell.abs.y).toBe(20);
    }
  }
  moved.mockClear();
  a.frame.dpr = b.frame.dpr = 1.25;
  for (const y of [42, 44.25, 46.25]) {
    a.scroll.scrollY = b.scroll.scrollY = y;
    expect(a.paint()).toEqual(b.paint());
  }
  expect(moved).not.toHaveBeenCalled();
});

it('rechecks clipped flares when moving a scroll row and keeps layout bounds for input', () => {
  const { batch, add, root, paint } = surface();
  const treated = vi.fn();
  Object.assign(batch, { surface: treated });
  const moved = vi.spyOn(batch.recording, 'replayMoved');
  const scroll = add(root, { style: { overflow: 'scroll' } }, { x: 0, y: 0, w: 100, h: 100 });
  scroll.contentHeight = 300;
  const row = add(
    scroll,
    { onPress() {}, style: { background: '#ffffff', edges: { left: { start: { shape: 'flare', radius: 20 } } } } },
    { x: 10, y: 40, w: 60, h: 30 },
  );
  paint();
  expect(treated).toHaveBeenCalledOnce();
  paint();
  expect(treated).toHaveBeenCalledOnce();
  scroll.scrollY = 10;
  paint();
  expect(moved).not.toHaveBeenCalled();
  expect(treated).toHaveBeenCalledTimes(2);
  expect(row.abs).toEqual({ x: 10, y: 30, w: 60, h: 30 });
  row.box.y = 120;
  row.repaint();
  paint();
  expect(treated).toHaveBeenCalledTimes(3);
  expect(row.abs.y).toBe(110);
});

it('does not reuse when a glyph, clip, theme, font, text scale or input space changes', () => {
  function scene(cached: boolean) {
    const s = surface(cached);
    const parent = s.add(s.root, { style: { overflow: 'hidden' } });
    const child = s.add(parent, { ...button(), children: 'one' }, undefined, 'text');
    return { ...s, parent, child };
  }
  const a = scene(true),
    b = scene(false);
  const check = () => expect(a.paint()).toEqual(b.paint());
  check();
  check();
  expect(a.painter.walked).toBe(1);
  for (const change of [
    (s: typeof a) => s.child.update({ ...s.child.props, children: 'two' }),
    (s: typeof a) => {
      s.frame.textColor = '#3377aa';
    },
    (s: typeof a) => {
      s.root.ctx.textScale = 1.5;
    },
    (s: typeof a) => {
      s.frame.dpr = 2;
    },
    (s: typeof a) => s.parent.update({ style: { overflow: 'hidden', translateX: 5 }, pointerEvents: 'none' }),
    (s: typeof a) =>
      s.frame.fonts.replace(
        new Font('default', 0, metrics, {
          ...texture('next'),
          width: metrics.atlas.width,
          height: metrics.atlas.height,
        }),
      ),
  ]) {
    change(a);
    change(b);
    check();
    expect(a.painter.walked).toBe(3);
    check();
  }
  expect(a.painter.hitList).toHaveLength(0);
});

it.each(['opacity', 'translateX', 'translateY', 'scale'] as const)(
  'refreshes nested %s bindings without replaying stale geometry or rewalking still siblings',
  (channel) => {
    const scene = (cached: boolean) => {
      const s = surface(cached);
      const system = new AnimatedValueSystem(() => 0);
      s.root.ctx.animatedValues = system;
      const source = new AnimatedValue(system, 1);
      const group = s.add(s.root);
      const node = s.add(group, { style: { [channel]: source.linear(0.5) } });
      const target = s.add(node, button());
      s.add(s.root, button('#00ff00'));
      const sample = () => {
        const { commands } = s.paint(10);
        return {
          commands,
          box: { ...target.abs },
          opacity: target.paintedOpacity,
          hit: s.painter.hitList.includes(target),
        };
      };
      return { sample, source, painter: s.painter };
    };
    const cached = scene(true),
      full = scene(false);
    const before = cached.sample();
    expect(before).toEqual(full.sample());
    cached.source.snapTo(2);
    full.source.snapTo(2);
    const after = cached.sample();
    expect(after).not.toEqual(before);
    expect(after).toEqual(full.sample());
    expect(cached.painter.walked).toBe(4);
  },
);

it('keeps focus and hover settling after input stops and does not freeze effects', () => {
  function scene(cached: boolean) {
    const s = surface(cached);
    const child = s.add(s.add(s.root), {
      ...button(),
      hoverStyle: { background: '#112233' },
      pressStyle: { translateX: 3 },
    });
    s.add(s.root, { style: { background: '#333333', breathe: 0.2 } });
    return { ...s, child };
  }
  const a = scene(true),
    b = scene(false);
  for (const on of [false, true, false]) {
    for (const s of [a, b]) s.child.focused = s.child.hovered = s.child.pressed = on;
    for (let n = 0; n < 8; n++) expect(a.paint()).toEqual(b.paint());
  }
});

it('keeps sampling transitions until they settle and honors reduction changes', () => {
  const a = surface(),
    b = surface(false);
  const nodes = [a, b].map((s) => s.add(s.root, button()));
  expect(a.paint()).toEqual(b.paint());
  for (const node of nodes) node.update({ ...button('#00ff00'), transition: 100 });
  for (const time of [20, 50, 75, 200, 201, 40]) expect(a.paint(time)).toEqual(b.paint(time));
  a.frame.reducedMotion = b.frame.reducedMotion = true;
  expect(a.paint()).toEqual(b.paint());
});

it('does not borrow stale descendants after hiding, reparenting or changing input order', () => {
  const a = table(true),
    b = table(false);
  const check = () => expect(a.paint()).toEqual(b.paint());
  check();
  for (const s of [a, b]) nth(s.rows, 1).row.hidden = true;
  check();
  for (const s of [a, b]) {
    const { cell, row } = nth(s.rows, 1);
    cell.update(button('#993333'));
    row.hidden = false;
    nth(s.rows, 4).row.append(cell);
    nth(s.rows, 3).row.update({ ...button(), zIndex: 22 });
  }
  check();
  check();
  for (const s of [a, b]) nth(s.rows, 4).cell.update({ style: { background: '#888888' } });
  check();
});

it('walks everything inside a region the browser scrolls, and all of it once more when that ends', () => {
  const a = table(true),
    b = table(false);
  expect(a.paint()).toEqual(b.paint());
  for (const s of [a, b]) s.frame.nativeScrolling = new Set([s.scroll]);
  expect(a.paint()).toEqual(b.paint());
  // All but the chrome beside the region.
  expect(a.painter.walked).toBe(a.painter.visible.length - 2);
  for (const s of [a, b]) {
    s.frame.nativeScrolling = undefined;
    s.scroll.update({ style: { overflow: 'hidden', translateY: 10 } });
  }
  expect(a.paint()).toEqual(b.paint());
  expect(a.painter.walked).toBe(a.painter.visible.length - 2);
});

it('copies the unchanged siblings in a layer until the layer itself changes', () => {
  const a = table(true, true),
    b = table(false, true);
  const change = (update: (s: typeof a) => void) => {
    for (const s of [a, b]) update(s);
    const { quads: _seen, ...copied } = a.paint();
    const { quads: _expected, ...walked } = b.paint();
    expect(copied).toEqual(walked);
    return a.painter.walked;
  };
  const everything = change(() => {});
  // The root, the panel, its region, the row and its cell.
  expect(change((s) => nth(s.rows, 1).cell.update(button('#123456')))).toBe(5);
  expect(change((s) => nth(s.rows, 1).cell.update(button('#654321')))).toBe(5);
  for (const style of [
    { translateX: 3 },
    { translateX: 3, opacity: 0.5 },
    { scale: 1.5 },
    { overflow: 'hidden' as const },
  ])
    expect(change((s) => s.panel.update({ layer: true, style }))).toBeGreaterThan(everything / 2);
});

for (const layer of [false, true])
  for (let seed = 1; seed <= 12; seed++)
    it(`matches complete traversal over 60 mutations${layer ? ' in a layer' : ''}: seed ${seed}`, () => {
      let state = seed;
      const roll = (n: number) => {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return Math.floor((state / 2 ** 32) * n);
      };
      const a = table(true, layer),
        b = table(false, layer);
      const decoders = [new RetainedLayerDecoder(), new RetainedLayerDecoder()];
      for (let i = 0; i < 60; i++) {
        const which = roll(6),
          op = roll(layer ? 18 : 16),
          v = roll(90),
          on = v % 2 === 1;
        for (const s of [a, b]) {
          const { row, cell } = nth(s.rows, which);
          switch (op) {
            case 0:
              s.scroll.scrollY = v;
              break;
            case 1:
              row.hidden = !row.hidden;
              break;
            case 2:
              cell.focused = on;
              break;
            case 3:
              row.hovered = on;
              break;
            case 4:
              cell.pressed = on;
              break;
            case 5:
              cell.update({ ...button(on ? '#334455' : '#006633'), disabled: on });
              break;
            case 6:
              row.update({ ...row.props, pointerEvents: on ? 'none' : 'auto', zIndex: v });
              break;
            case 7:
              cell.update({ style: { background: '#77aa88', scale: v / 60, opacity: v / 90 }, transition: 100 });
              break;
            case 8:
              row.update({ style: { overflow: on ? 'hidden' : 'visible', background: '#2299aa', translateX: v - 10 } });
              break;
            case 9:
              s.frame.reducedMotion = on;
              break;
            case 10:
              s.frame.dpr = on ? 1 : 1.25;
              break;
            case 11:
              s.scroll.append(row);
              break;
            case 12:
              row.update({ ...button(), hoverStyle: { glow: { color: '#335588' } } });
              break;
            case 13:
              cell.update({ ...button(), fill: v / 90 });
              break;
            case 14:
              s.frame.focusRing = on ? '#ddaa88' : '#99bbcc';
              break;
            case 15:
              s.frame.nativeScrolling = on ? new Set([s.scroll]) : undefined;
              break;
            case 16:
              s.panel.update({ layer: true, style: { translateX: v, opacity: on ? 1 : 0.5 } });
              break;
            case 17:
              row.update({ ...button(), layer: on });
              break;
          }
        }
        const results = [a, b].map((s, side) => {
          const { quads: _quads, ...result } = s.paint();
          // Whether a whole layer was left out as unchanged also depends on commands that draw nothing.
          const { commands, resources } = nth(decoders, side).decode(s.batch.frame);
          return { ...result, commands: drawn([...commands]).map(round), resources };
        });
        expect(results[0], 'iteration ' + i).toEqual(results[1]);
      }
    });

it('resumes replay once focus, press and hover settle at ordinary frame intervals', () => {
  function scene(cached: boolean) {
    const s = surface(cached);
    const child = s.add(s.add(s.root), {
      ...button(),
      hoverStyle: { background: '#777777' },
      pressStyle: { translateX: 16 },
    });
    return { ...s, child };
  }
  const a = scene(true),
    b = scene(false);
  for (const on of [true, false]) {
    for (const s of [a, b]) s.child.focused = s.child.pressed = s.child.hovered = on;
    for (let i = 0; i < 180; i++) {
      const actual = a.paint(),
        expected = b.paint();
      if (i === 3 || i === 179) expect(actual).toEqual(expected);
      if (i === 3) expect(a.painter.walked).toBe(3);
    }
    expect(a.painter.walked).toBe(1);
    expect([a.child.focusT, a.child.hoverT, a.child.pressT]).toEqual(Array(3).fill(Number(on)));
  }
});

it('samples state blends on the frame clock, independent of cadence and repeated paint passes', () => {
  const s = surface();
  const child = s.add(s.root, { ...button(), hoverStyle: { opacity: 0.4 }, pressStyle: { translateX: 8 } });
  s.paint(0);
  child.hovered = child.pressed = child.focused = true;
  s.paint(10);
  expect(child.hoverT).toBe(0);
  expect(s.painter.canRetain(true)).toBe(false);
  for (const elapsed of [10, 32, 64, 112, 200, 300]) {
    s.frame.dt = 0;
    const once = s.paint(10 + elapsed);
    expect(Math.abs(child.hoverT - (1 - Math.exp(-0.014 * elapsed)))).toBeLessThan(0.015);
    expect(Math.abs(child.pressT - (1 - Math.exp(-0.022 * elapsed)))).toBeLessThan(0.015);
    expect(child.focusT).toBe(child.hoverT);
    s.frame.dt = 1;
    expect(s.paint(10 + elapsed)).toEqual(once);
  }
  s.paint(500);
  expect(s.painter.canRetain(true)).toBe(true);
  child.focused = false;
  s.paint(501);
  expect(s.paint(901).quads).toBe(2);
  expect(s.paint(951).quads).toBe(1);
  expect(s.painter.canRetain(true)).toBe(true);
});

it('retargets state colors continuously without restarting a base transition on each sample', () => {
  const s = surface();
  const child = s.add(s.root, {
    ...button('#000000'),
    hoverStyle: { background: '#ffffff' },
    pressStyle: { background: '#ff0000' },
    transition: 1000,
  });
  const rect = vi.spyOn(s.batch, 'rect');
  const color = (now: number) => {
    s.paint(now);
    return present(rect.mock.lastCall, 'lastCall')[4];
  };
  color(0);
  child.hovered = true;
  color(10);
  const at = color(90);
  expect(at[1]).toBeGreaterThan(0.5);
  expect(at[1]).toBeCloseTo(child.hoverT, 6);
  child.hovered = false;
  child.pressed = true;
  expect(color(90)).toEqual(at);
  const later = color(130);
  expect(later[1]).toBeLessThan(at[1]);
  expect(later[0]).toBeGreaterThan(later[1]);
  expect(color(550)).toEqual([1, 0, 0, 1]);
  expect(s.painter.canRetain(true)).toBe(true);
});

it('scales state durations, snapping running blends under reduction or a zero scale', () => {
  const s = surface();
  const child = s.add(s.root, { ...button(), hoverStyle: { opacity: 0.2 } });
  s.frame.motion = { duration: 100, curve: [0, 0, 1, 1], reducedMotion: false, animationScale: 2 };
  s.paint(0);
  child.hovered = true;
  s.paint(10);
  s.paint(110);
  expect(Math.abs(child.hoverT - (1 - Math.exp(-0.7)))).toBeLessThan(0.015);
  s.frame.motion = { ...s.frame.motion, animationScale: 0 };
  s.paint(111);
  expect(child.hoverT).toBe(1);
  expect(s.painter.canRetain(true)).toBe(true);
  s.frame.motion = { ...s.frame.motion, animationScale: 1 };
  child.hovered = false;
  s.paint(120);
  s.paint(140);
  expect(child.hoverT).toBeGreaterThan(0);
  expect(child.hoverT).toBeLessThan(1);
  s.frame.reducedMotion = true;
  s.paint(141);
  expect(child.hoverT).toBe(0);
  expect(s.painter.canRetain(true)).toBe(true);
});

function cells(reusePaint: boolean, recording = false) {
  const s = surface(recording);
  s.frame.dpr = 1.25;
  const scroll = s.add(s.root, { style: { overflow: 'scroll' } }, { x: 1.25, y: 6.5, w: 180, h: 80 });
  scroll.contentHeight = 400;
  const row = s.add(
    scroll,
    { reusePaint, role: 'option', label: 'Row', selected: false, onPress() {} },
    { x: 3.5, y: 20.25, w: 140, h: 24 },
  );
  const wrap = s.add(
    row,
    { reusePaint, style: { overflow: 'hidden', paddingX: 6 } },
    { x: 5, y: 1.25, w: 60, h: 21.5 },
  );
  const label = s.add(
    wrap,
    { reusePaint, children: 'label', style: { color: '#5588aa' }, pointerEvents: 'none' },
    { x: 2, y: 0, w: 56, h: 20 },
    'text',
  );
  const toggle = s.add(
    wrap,
    { reusePaint, role: 'button', label: 'Open', onPress() {} },
    { x: 48, y: 0, w: 18, h: 14 },
  );
  const child = s.add(toggle, button());
  return { ...s, scroll, row, wrap, label, toggle, child };
}

it('invalidates reusable glyph commands on a wrap-only change', () => {
  const { frame, add, root, paint } = surface(false);
  const props = (textWrap: 'none' | 'normal') => ({
    reusePaint: true,
    children: 'AA\u200bAA',
    style: { textWrap, fontSize: 16, color: '#5588aa' },
    pointerEvents: 'none' as const,
  });
  const width = frame.fonts.get('default').glyph(65).advance * 32 + 0.1;
  const node = add(root, props('none'), { x: 0, y: 0, w: width, h: 80 }, 'text');
  const first = paint().commands;
  expect(node.reusablePaint?.text).toBeDefined();
  expect(paint().commands).toEqual(first);
  node.update(props('normal'));
  const wrapped = paint().commands;
  expect(wrapped).not.toEqual(first);
  expect(paint().commands).toEqual(wrapped);
  node.update(props('none'));
  expect(paint().commands).toEqual(first);
});

it('reuses atlas shaping and stable wrapper geometry targets while rebuilding clipped row hits', () => {
  const a = cells(true),
    b = cells(false);
  const shape = vi.spyOn(a.frame.fonts, 'shape');
  const targets = vi.spyOn(a.row.tweens, 'get');
  for (const offset of [0, 4.5, 23.75, 51, 3]) {
    a.scroll.scrollY = b.scroll.scrollY = offset;
    expect(a.paint()).toEqual(b.paint());
    expect(a.painter.hitList).toEqual([a.scroll, a.row, a.toggle, a.child]);
    if (offset) expect(targets).not.toHaveBeenCalled();
    targets.mockClear();
  }
  expect(shape).toHaveBeenCalledTimes(1);
});

it('paints selected newlines on blank rows and extends a selection across wraps', () => {
  const s = surface(false);
  const label = s.add(s.root, { children: 'A\n\nB' }, { x: 0, y: 0, w: 180, h: 120 }, 'text');
  const rect = vi.spyOn(s.batch, 'rect');
  function painted(start: number, end: number) {
    rect.mockClear();
    label.textSelection = [start, end];
    s.paint();
    return rect.mock.calls.map(([x, y, w, h]) => ({ x, y, w, h }));
  }
  const first = nth(painted(0, 1), 0);
  const newline = painted(1, 3);
  expect(newline).toHaveLength(2);
  expect(newline[0]).toEqual({ ...first, x: first.w, w: first.h / 4 });
  expect(newline[1]).toEqual({ ...first, y: first.h, w: first.h / 4 });
  expect(painted(1, 1)).toEqual([]);
  expect(nth(painted(0, 4), 0).w).toBeCloseTo(first.w + first.h / 4);
  expect(painted(3, 4)).toHaveLength(1);
  label.update({ children: 'AB' });
  label.box.w = first.w + 0.01;
  const wrapped = painted(0, 2);
  expect(wrapped).toHaveLength(2);
  expect(nth(wrapped, 0).w).toBeCloseTo(first.w + first.h / 4);
  expect(painted(1, 2)).toEqual([wrapped[1]]);
});

it('invalidates saved labels for width, text scale, new content, color and selection', () => {
  const a = cells(true),
    b = cells(false);
  const shape = vi.spyOn(a.frame.fonts, 'shape');
  const check = () => expect(a.paint()).toEqual(b.paint());
  check();
  check();
  expect(shape).toHaveBeenCalledTimes(1);
  for (const update of [
    (s: typeof a) => {
      s.label.box.w = 42;
    },
    (s: typeof a) => {
      s.root.ctx.textScale = 1.5;
    },
    (s: typeof a) => {
      s.label.update({ ...s.label.props, children: 'new words' });
    },
    (s: typeof a) => {
      s.label.update({ ...s.label.props, style: { color: '#aa4411' } });
    },
    (s: typeof a) => {
      s.frame.emphasisColor = '#dddddd';
    },
    (s: typeof a) => {
      s.label.textSelection = [0, 2];
    },
    (s: typeof a) => {
      s.label.textSelection = undefined;
    },
  ]) {
    shape.mockClear();
    update(a);
    update(b);
    check();
    expect(shape).toHaveBeenCalledOnce();
    check();
  }
});

it('does not pin atlas entries through eviction or replacement', () => {
  const a = cells(true),
    b = cells(false);
  const shape = vi.spyOn(a.frame.fonts, 'shape');
  expect(a.paint()).toEqual(b.paint());
  for (let i = 0; i < 2001; i++) a.frame.fonts.shape('value ' + i, a.label.textStyle(), 90);
  shape.mockClear();
  expect(a.paint()).toEqual(b.paint());
  expect(shape).toHaveBeenCalledOnce();
  for (const s of [a, b])
    s.frame.fonts.replace(
      new Font('default', 0, metrics, { ...texture('next'), width: metrics.atlas.width, height: metrics.atlas.height }),
    );
  expect(a.paint()).toEqual(b.paint());
  expect(shape).toHaveBeenCalledTimes(2);
});

it('does not replay stale selections through the portable command cache', () => {
  const a = cells(true, true),
    b = cells(false);
  expect(a.paint()).toEqual(b.paint());
  for (const selected of [true, false]) {
    for (const s of [a, b]) s.label.textSelection = selected ? [0, 2] : undefined;
    expect(a.paint()).toEqual(b.paint());
  }
});

it('keeps positioned labels out of hit testing while following live layout coordinates', () => {
  const a = cells(true),
    b = cells(false);
  for (const s of [a, b])
    s.label.update({ ...s.label.props, style: { position: 'absolute', left: 4, top: 2, width: 56, color: '#2255aa' } });
  const shape = vi.spyOn(a.frame.fonts, 'shape');
  for (const left of [4, 10.25, -8]) {
    a.label.box.x = b.label.box.x = left;
    expect(a.paint()).toEqual(b.paint());
    expect(a.painter.hitList).not.toContain(a.label);
  }
  expect(shape).toHaveBeenCalledOnce();
});

it('rebuilds nested content across independent updates, decoration and input changes', () => {
  const a = cells(true),
    b = cells(false);
  const check = () => expect(a.paint()).toEqual(b.paint());
  check();
  check();
  for (const change of [
    (s: typeof a) => {
      s.child.update(button('#44aa88'));
      s.wrap.box.w = 22;
    },
    (s: typeof a) => {
      s.toggle.hovered = true;
      s.toggle.focused = true;
    },
    (s: typeof a) => {
      s.toggle.hovered = false;
      s.toggle.focused = false;
      s.row.update({
        ...s.row.props,
        selected: true,
        style: { overflow: 'hidden', background: '#776655', borderWidth: 1, borderColor: '#ffffff' },
      });
    },
    (s: typeof a) => {
      s.scroll.update({ pointerEvents: 'none', style: { overflow: 'scroll', opacity: 0.5, scale: 0.9 } });
    },
    (s: typeof a) => {
      s.toggle.remove(s.child, false);
    },
    (s: typeof a) => {
      s.scroll.update({ style: { overflow: 'scroll' } });
      s.toggle.append(s.child);
      s.toggle.box.x = -20;
      s.child.box.x = 22;
    },
    (s: typeof a) => {
      s.wrap.update({ ...s.wrap.props, transition: 100, style: { opacity: 0.5, translateX: 20 } });
    },
  ]) {
    change(a);
    change(b);
    check();
    check();
  }
});

it('reuses only the live native paint slot, never the atlas or an evicted measurement', () => {
  const a = cells(true),
    b = cells(false);
  const atlas = vi.spyOn(a.frame.fonts, 'shape');
  const left = new FixedText(),
    right = new FixedText();
  a.root.ctx.nativeText = left;
  b.root.ctx.nativeText = right;
  const probe = (width: number, slot: 0 | 1) => {
    for (const s of [a, b]) s.label.nativeShape(width, slot);
  };
  const compare = () => {
    const output = a.paint();
    expect(output).toEqual(b.paint());
    expect(left.runs).toEqual(right.runs);
    expect(left.runs.size).toBeLessThanOrEqual(2);
    for (let i = 0; i < output.commands.length; i += stride)
      if (output.commands[i] === DrawOp.TextRun) expect(left.runs.has(nth(output.commands, i + 1))).toBe(true);
  };
  probe(a.label.box.w, 0);
  compare();
  probe(120, 0);
  probe(140, 0);
  expect([...left.runs.keys()]).toEqual([1, 3]);
  const lookup = vi.spyOn(a.label, 'nativeShape');
  for (const offset of [2, 3.25, 20]) {
    a.scroll.scrollY = b.scroll.scrollY = offset;
    compare();
  }
  expect(lookup).not.toHaveBeenCalled();
  probe(80, 1);
  expect(left.runs.has(1)).toBe(false);
  lookup.mockClear();
  compare();
  expect(lookup).toHaveBeenCalledOnce();

  for (const update of [
    (s: typeof a) => {
      s.label.box.w = 45;
    },
    (s: typeof a) => {
      s.root.ctx.textScale = 1.5;
    },
    (s: typeof a) => {
      s.label.update({ ...s.label.props, children: 'different' });
    },
    (s: typeof a) => {
      s.label.update({ ...s.label.props, style: { fontSize: 12, color: '#ff00ff' } });
    },
    (s: typeof a) => {
      s.frame.emphasisColor = '#ff9900';
    },
    (s: typeof a) => {
      s.frame.reducedMotion = true;
    },
  ]) {
    update(a);
    update(b);
    lookup.mockClear();
    compare();
    compare();
    expect(lookup).toHaveBeenCalledOnce();
  }
  for (const update of [
    (s: typeof a) => {
      s.row.update({ ...s.row.props, style: { opacity: 0.5 } });
    },
    (s: typeof a) => {
      s.row.update({ ...s.row.props, style: {} });
      s.label.update({
        ...s.label.props,
        nativeSelection: { start: 0, end: 2, color: '#123456', caretColor: '#abcdef' },
      });
    },
    (s: typeof a) => {
      s.label.update({
        children: 'rich',
        reusePaint: s.label.props.reusePaint,
        style: { color: '#ffaa11' },
        rich: true,
      });
    },
  ]) {
    update(a);
    update(b);
    lookup.mockClear();
    compare();
    compare();
    expect(lookup).toHaveBeenCalledTimes(2);
  }
  expect(atlas).not.toHaveBeenCalled();
  a.root.destroy();
  b.root.destroy();
  expect(left.runs.size + right.runs.size).toBe(0);
});

it.each([true, false])('never replays a stale label across provider changes (recording: %s)', (recording) => {
  const s = cells(true, recording);
  const first = new FixedText(),
    second = new FixedText();
  const atlas = s.paint();
  s.root.ctx.nativeText = first;
  s.paint();
  expect(first.runs.size).toBe(1);
  s.root.ctx.nativeText = second;
  s.paint();
  expect(first.runs.size).toBe(0);
  expect(second.runs.size).toBe(1);
  s.root.ctx.nativeText = undefined;
  expect(s.paint()).toEqual(atlas);
  s.root.destroy();
  expect(second.runs.size).toBe(0);
});

it.each([false, true])('drops native reuse on passes without text commands (recording: %s)', (recording) => {
  const s = cells(true, recording);
  const provider = new FixedText();
  s.root.ctx.nativeText = provider;
  const first = s.paint();
  const lookup = vi.spyOn(s.label, 'nativeShape');
  Object.defineProperty(s.batch, 'textRun', { value: undefined, configurable: true });
  expect(s.paint().commands).not.toEqual(first.commands);
  expect(s.label.reusablePaint).toBeUndefined();
  Reflect.deleteProperty(s.batch, 'textRun');
  expect(s.paint()).toEqual(first);
  expect(s.paint()).toEqual(first);
  expect(lookup).toHaveBeenCalledOnce();
  s.root.destroy();
  expect(provider.runs.size).toBe(0);
});

it('rejects custom props and styled or interactive labels', () => {
  const inherits = { color: '#333333' };
  Object.setPrototypeOf(inherits, { opacity: 0.5 });
  for (const change of [
    (s: ReturnType<typeof cells>) => s.label.update({ ...s.label.props, onPress() {} }),
    (s: ReturnType<typeof cells>) => s.label.update({ ...s.label.props, rich: true }),
    (s: ReturnType<typeof cells>) => s.label.update({ ...s.label.props, style: { color: '#77aa88', shadow: true } }),
    (s: ReturnType<typeof cells>) => s.label.update({ ...s.label.props, style: { color: '#44aa88', translateY: 4 } }),
    (s: ReturnType<typeof cells>) => s.label.update({ ...s.label.props, style: inherits }),
    (s: ReturnType<typeof cells>) => s.label.update({ ...s.label.props, style: undefined }),
  ]) {
    const s = cells(true);
    change(s);
    const shape = vi.spyOn(s.frame.fonts, 'shape');
    const first = s.paint();
    expect(s.paint()).toEqual(first);
    expect(shape).toHaveBeenCalledTimes(2);
  }
});

it('keeps a retained branch live across fractional step boundaries and reuses its settled frame', () => {
  const { add, root, paint, painter } = surface();
  const scroll = add(root, { style: { overflow: 'scroll' }, scrollContent: { height: 50000000, origin: 40000000 } });
  scroll.scrollY = 40000006;
  const branch = add(scroll);
  const child = add(branch, button());
  paint(0);
  child.update({
    style: { background: '#ff0000', translateX: 30 },
    transition: { translateX: { duration: 1000, curve: { steps: 2 } } },
  });
  paint(24.1);
  for (const [now, x] of [
    [524.099, 0],
    [524.1, 15],
    [1024.099, 15],
    [1024.1, 30],
  ] as const) {
    paint(now);
    expect(child.abs).toMatchObject({ x, y: -6 });
    expect(painter.walked).toBe(4);
  }
  const final = paint(1024.2);
  expect(painter.walked).toBe(1);
  expect(paint(1100)).toEqual(final);
});

it('retains the reversed presentation endpoint rather than the model after the last repeat', () => {
  const { add, root, paint, painter } = surface();
  const child = add(root, button());
  paint(0);
  child.update({
    style: { background: '#ff0000', translateX: 100 },
    transition: { translateX: { duration: 1000, curve: 'linear', speed: 2.7, repeat: 1, autoreverse: true } },
  });
  const start = 141.7;
  paint(start);
  expect(paint(start + 1000 / 2.7).commands[1]).toBe(100);
  const final = paint(start + 2000 / 2.7);
  expect(final.commands[1]).toBe(0);
  expect(paint()).toEqual(final);
  expect(painter.walked).toBe(1);
});

it('invalidates replay for imperative selection changes without requiring a prop update', () => {
  function scene(cached: boolean) {
    const s = surface(cached);
    const parent = s.add(s.root);
    const text = s.add(parent, { children: 'Selected' }, undefined, 'text');
    return { ...s, text };
  }
  const cached = scene(true),
    direct = scene(false);
  expect(cached.paint()).toEqual(direct.paint());
  for (const range of [[0, 4], [2, 6], undefined] as const) {
    cached.text.textSelection = direct.text.textSelection = range;
    expect(cached.paint()).toEqual(direct.paint());
    expect(cached.painter.walked).toBe(3);
    expect(cached.paint()).toEqual(direct.paint());
    expect(cached.painter.walked).toBe(1);
  }
});

it('does not replace an autoreversed cell endpoint with the default target after removing transition props', () => {
  const a = cells(true),
    b = cells(false);
  const check = (time: number) => expect(a.paint(time)).toEqual(b.paint(time));
  for (const s of [a, b]) s.row.update({ ...s.row.props, style: { translateX: 22 } });
  check(0);
  for (const s of [a, b])
    s.row.update({
      ...s.row.props,
      style: { translateX: 0 },
      transition: {
        translateX: {
          duration: 100,
          curve: 'linear',
          repeat: 1,
          autoreverse: true,
        },
      },
    });
  check(10);
  check(210);
  for (const s of [a, b])
    s.row.update({
      reusePaint: s === a,
      role: 'option',
      label: 'Row',
      selected: false,
      onPress() {},
    });
  check(220);
  check(230);
});

it('aligns portable arc scanlines to the final device grid through nested fractional layers', () => {
  const s = surface(true, 2);
  s.frame.dpr = 2;
  const decoder = new RetainedLayerDecoder();
  const group = s.add(s.root, { layer: true }, { x: 1.125, y: 2.25, w: 40, h: 40 });
  s.add(
    group,
    { layer: true, progressRing: { value: 0.75, width: 2, color: '#ff000080', trackColor: 'transparent' } },
    { x: 0.125, y: 1, w: 16, h: 16 },
  );
  for (const offset of [0, 0.125, 0.125]) {
    group.update({ layer: true, style: { translateY: offset } });
    s.paint();
    const { commands } = decoder.decode(s.batch.frame);
    let x = 0,
      y = 0,
      count = 0;
    for (let i = 0; i < commands.length; i += stride) {
      if (commands[i] === DrawOp.LayerOpen) {
        x += nth(commands, i + 2);
        y += nth(commands, i + 3);
      }
      if (commands[i] === DrawOp.Rect) {
        expect(Number.isInteger(x + nth(commands, i + 1))).toBe(true);
        expect(Number.isInteger(y + nth(commands, i + 2))).toBe(true);
        count++;
      }
    }
    expect(count).toBeGreaterThan(0);
  }
});

it('reprojects the measured exit through scrolling and re-layout without moving it within its content tiles', () => {
  const { root, add, frame, batch, paint, painter } = surface(false);
  const viewport = add(root, { style: { overflow: 'scroll' } }, { x: 40, y: 70, w: 180, h: 130 });
  viewport.scrollY = 35;
  const parent = add(viewport, { style: { translateX: 15, translateY: 120 } });
  const child = add(
    parent,
    {
      style: { background: '#fff' },
      exit: { opacity: 0, animation: { type: 'timing', curve: 'linear', duration: 100 } },
    },
    { x: 5, y: 7, w: 20, h: 12 },
  );
  paint(0);
  expect(child.abs).toMatchObject({ x: 60, y: 162 });
  child.beginExit();
  parent.update({ style: { translateX: 1, translateY: 10 } });
  paint(0);
  viewport.scrollY = 45;
  frame.now = 50;
  painter.measure(root, frame);
  const measured = { ...child.abs };
  const raster = new Painter();
  function tile(offset: number) {
    batch.begin(180, 128, 0);
    raster.paintScrollContent(viewport, frame, offset, 128);
    batch.end();
    const { commands } = batch.frame;
    for (let at = 0; at < commands.length; at += stride)
      if (commands[at] === DrawOp.Rect) return [commands[at + 1], commands[at + 2], commands[at + 8]];
  }
  painter.measure(root, frame);
  const first = tile(90);
  const second = tile(110);
  paint(50);
  expect(child.abs).toMatchObject({ x: 60, y: 152 });
  expect(measured).toEqual(child.abs);
  expect(first).toEqual([20, 37, 0.5]);
  expect(second).toEqual([20, 17, 0.5]);
  expect(tile(90)).toEqual(first);
  viewport.scrollY = 55;
  paint(75);
  expect(child.abs.y).toBe(142);
  expect(tile(90)).toEqual([20, 37, 0.25]);
});

it('measures outgoing subtrees in paint order without restoring modal or hit eligibility', () => {
  const { root, add, frame, painter, paint } = surface();
  const back = add(root, button());
  const pane = add(root, {
    modal: true,
    exit: { opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } },
  });
  const child = add(pane, button());
  const front = add(root, button());
  paint(0);
  expect(pane.beginExit()).toBe(true);
  paint(0);
  frame.now = 50;
  const ids = (nodes: readonly HostNode[]) => nodes.map((node) => node.id);
  expect(ids(painter.measure(root, frame))).toEqual(ids([root, back, pane, child, front]));
  expect(ids(painter.visible)).toEqual(ids([root, back, front]));
  expect(ids(painter.hitList)).toEqual(ids([back, front]));
  frame.now = 100;
  expect(ids(painter.measure(root, frame))).toEqual(ids([root, back, front]));
});

it.for([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
] as const)('applies nested scroll deltas once when a layer changes from %s to %s', ([before, after]) => {
  const { root, add, paint } = surface(false, 2);
  const area = { style: { overflow: 'scroll' as const } };
  const outer = add(root, area, { x: 0, y: 0, w: 240, h: 180 });
  const middle = add(outer, { layer: before }, { x: 0, y: 30, w: 180, h: 120 });
  const inner = add(middle, area, { x: 0, y: 10, w: 150, h: 100 });
  const child = add(
    inner,
    { style: { background: '#fff' }, exit: { opacity: 0, duration: 100 } },
    { x: 0, y: 70, w: 20, h: 10 },
  );
  outer.scrollY = 7;
  inner.scrollY = 8;
  paint(0);
  expect(child.abs.y).toBe(95);
  child.beginExit();
  middle.update({ layer: after });
  outer.scrollY = 17;
  inner.scrollY = 13;
  paint(0);
  expect(child.abs.y).toBe(80);
  outer.scrollY = 8;
  inner.scrollY = 9;
  paint(40);
  expect(child.abs.y).toBe(93);
});

it('keeps a retiring viewport frozen while surviving outer scroll and elastic offsets carry its exit', () => {
  const { root, add, paint } = surface(false);
  const outer = add(root, { style: { overflow: 'scroll' } }, { x: 0, y: 0, w: 300, h: 200 });
  const inner = add(
    outer,
    { style: { overflow: 'scroll' }, exit: { opacity: 0, duration: 100 } },
    { x: 0, y: 30, w: 220, h: 150 },
  );
  const child = add(inner, button(), { x: 0, y: 60, w: 20, h: 10 });
  inner.scrollY = 10;
  outer.scrollY = 20;
  paint(0);
  expect(child.abs.y).toBe(60);
  inner.beginExit();
  inner.scrollY = 40;
  outer.scrollY = 30;
  outer.overscrollY = 3;
  paint(0);
  expect(child.abs.y).toBe(47);
  outer.overscrollY = 0;
  paint(50);
  expect(child.abs.y).toBe(50);
});

it.for([false, true])(
  'keeps exiting layout offsets under a dropped anisotropic group (placement retained: %s)',
  (layer) => {
    const { root, add, paint, frame, painter } = surface(false, 2);
    const parent = add(root, { layer, style: { scaleX: 2, scaleY: 0.5 } }, { x: 100, y: 100, w: 100, h: 100 });
    const child = add(
      parent,
      { style: { background: '#fff' }, exit: { opacity: 0, duration: 100 } },
      { x: 20, y: 20, w: 20, h: 20 },
    );
    paint(0);
    const expected = { x: 90, y: 135, w: 40, h: 10 };
    expect(child.abs).toEqual(expected);
    child.beginExit();
    parent.update({ layer });
    painter.measure(root, frame);
    expect(child.abs).toEqual(expected);
    paint(0);
    expect(child.abs).toEqual(expected);
    const serial = root.ctx.nextNodeId;
    paint(50);
    expect(child.abs).toEqual(expected);
    expect(root.ctx.nextNodeId).toBe(serial);
  },
);

// Read all four corners from the submitted layers, not just the axis-aligned
// hit footprint: losing a reflection, rotation or shear can preserve bounds.
function projectedRects(data: Float32Array) {
  const stack: Float32Array[] = [];
  const result: number[] = [];
  for (let i = 0; i < data.length; i += stride) {
    const op = data[i];
    if (op === DrawOp.LayerOpen) stack.push(data.subarray(i, i + stride));
    if (op === DrawOp.LayerClose) stack.pop();
    if (op !== DrawOp.Rect) continue;
    for (const u of [0, 1])
      for (const v of [0, 1]) {
        let x = nth(data, i + 1) + u * nth(data, i + 3),
          y = nth(data, i + 2) + v * nth(data, i + 4);
        for (let j = stack.length - 1; j >= 0; j--) {
          const l = nth(stack, j),
            ax = nth(l, 4) * nth(l, 6),
            ay = nth(l, 5) * nth(l, 7);
          const dx = (x - ax) * nth(l, 11),
            dy = (y - ay) * nth(l, 12),
            cos = Math.cos(nth(l, 13)),
            sin = Math.sin(nth(l, 13));
          x = nth(l, 2) + ax + nth(l, 9) + cos * dx - sin * dy;
          y = nth(l, 3) + ay + nth(l, 10) + sin * dx + cos * dy;
        }
        result.push(x, y);
      }
  }
  expect(stack).toHaveLength(0);
  return result;
}

it('bridges shear across moving layer boundaries for the complete fading subtree', () => {
  const { root, add, paint, batch, frame } = surface(false, 2);
  frame.dpr = 2;
  const outer = add(
    root,
    { style: { scaleX: 1.7, scaleY: 0.8, rotate: 0.63, anchorX: 0.2 } },
    { x: 15, y: 25, w: 170, h: 120 },
  );
  const inner = add(
    outer,
    { style: { scaleX: 0.6, scaleY: 1.3, rotate: -0.41, anchorY: 0.8 } },
    { x: 18, y: 7, w: 80, h: 90 },
  );
  const child = add(
    inner,
    { style: { background: '#fff' }, exit: { opacity: 0, duration: 100 } },
    { x: 8, y: 12, w: 60, h: 50 },
  );
  add(child, { style: { background: '#fff', rotate: 0.4, scaleX: 0.75 } }, { x: 9, y: 7, w: 20, h: 10 });
  const decoder = new RetainedLayerDecoder();
  const sample = (time: number) => {
    paint(time);
    return projectedRects(decoder.decode(batch.frame).commands);
  };
  const expected = sample(0);
  expect(expected).toHaveLength(16);
  child.beginExit();
  outer.update({});
  inner.update({});
  const verify = (time: number) => {
    const actual = sample(time);
    expect(actual).toHaveLength(expected.length);
    for (let i = 0; i < actual.length; i++) expect(actual[i]).toBeCloseTo(nth(expected, i), 3);
  };
  verify(0);
  verify(10);
  inner.update({ style: { scaleX: 1.7, scaleY: 0.6, rotate: -0.7 } });
  verify(25);
  inner.update({});
  verify(50);
  expect(sample(110)).toEqual([]);
});

it('scrolled exits keep their former axes for local slides and release their wrapper with the content', () => {
  const { root, add, paint, batch } = surface(false, 2);
  const scroll = add(root, { style: { overflow: 'scroll' } }, { x: 0, y: 0, w: 250, h: 200 });
  const parent = add(
    scroll,
    { style: { scaleX: 2, rotate: Math.PI / 2, anchorX: 0, anchorY: 0 } },
    { x: 100, y: 20, w: 80, h: 80 },
  );
  const child = add(
    parent,
    {
      style: { background: '#fff' },
      exit: { translateX: 20, opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } },
    },
    { x: 10, y: 15, w: 20, h: 10 },
  );
  const decoder = new RetainedLayerDecoder();
  paint(0);
  const before = projectedRects(decoder.decode(batch.frame).commands);
  expect(before).toHaveLength(8);
  child.beginExit();
  parent.update({});
  paint(0);
  decoder.decode(batch.frame);
  scroll.scrollY = 15;
  paint(50);
  const half = projectedRects(decoder.decode(batch.frame).commands);
  expect(half).toHaveLength(8);
  // Local +10 on X becomes +20 on Y, then the viewport moves up 15.
  half.forEach((v, i) => expect(v).toBeCloseTo(nth(before, i) + (i % 2 ? 5 : 0), 4));
  paint(100);
  const stream = decoder.decode(batch.frame).commands;
  for (let i = 0; i < stream.length; i += stride) expect(stream[i]).not.toBe(DrawOp.LayerOpen);
});

it.for([1, 2] as const)(
  'carries an earlier child exit through parent motion without losing its reflow gap (v%s)',
  (version) => {
    const { root, add, paint, painter, frame } = surface(false, version);
    const viewport = add(root, { style: { overflow: 'scroll' } }, { x: 0, y: 0, w: 220, h: 220 });
    viewport.scrollY = 5;
    const animation = { type: 'timing', duration: 100, curve: 'linear' } as const;
    const exit = { translateX: 50, scale: 0.5, animation };
    const panel = add(viewport, { exit, style: { translateY: 16 } }, { x: 0, y: 40, w: 100, h: 100 });
    const box = { x: 10, y: 15, w: 20, h: 20 };
    const first = add(panel, { style: { background: '#fff' }, exit: { opacity: 0, animation } }, box);
    const second = add(panel, { style: { background: '#00f' } }, box);
    paint(0);
    first.beginExit();
    panel.update({ exit });
    paint(0);
    paint(20);
    expect(first.abs.y - second.abs.y).toBe(16);
    panel.beginExit();
    paint(20);
    viewport.scrollY = 15;
    frame.now = 70;
    painter.measure(root, frame);
    const measured = { ...first.abs };
    paint(70);
    // The incoming scroll delta belongs to the panel. Its own slide,
    // center-pivot zoom and the child's 16-point reflow gap apply once.
    expect(second.abs).toEqual({ x: 45, y: 48.75, w: 15, h: 15 });
    expect(first.abs).toEqual({ x: 45, y: 60.75, w: 15, h: 15 });
    expect(measured).toEqual(first.abs);
    expect(first.paintedOpacity).toBeCloseTo(0.3);
  },
);

it('projects an earlier child exit through a retiring inline parent into a content tile', () => {
  const { root, add, paint, batch, frame } = surface(false);
  const viewport = add(root, { style: { overflow: 'scroll' } }, { x: 30, y: 20, w: 200, h: 180 });
  viewport.scrollY = 30;
  const animation = { type: 'timing', duration: 100, curve: 'linear' } as const;
  const parent = add(viewport, { exit: { translateY: 40, animation } }, { x: 20, y: 80, w: 80, h: 80 });
  const child = add(
    parent,
    { style: { background: '#fff' }, exit: { opacity: 0, animation } },
    { x: 5, y: 5, w: 20, h: 20 },
  );
  paint(0);
  child.beginExit();
  paint(0);
  parent.beginExit();
  paint(10);
  frame.now = 60;
  batch.begin(200, 128, 0);
  new Painter().paintScrollContent(viewport, frame, 50, 128);
  batch.end();
  expect(child.abs).toEqual({ x: 25, y: 55, w: 20, h: 20 });
  paint(60);
  expect(child.abs).toEqual({ x: 55, y: 95, w: 20, h: 20 });
});

it('carries the reflow gap in the former axes after an outer layer is removed during nested exits', () => {
  const { root, add, paint, batch } = surface(false, 2);
  const box = { x: 0, y: 0, w: 80, h: 80 };
  const angle = 0.37;
  const scaleX = 1.8;
  const group = add(root, { style: { scaleX, scaleY: 0.7, rotate: angle } }, box);
  const animation = { type: 'timing', duration: 100, curve: 'linear' } as const;
  const exit = { translateX: 30, animation };
  const parent = add(group, { exit, style: { translateY: 13 } }, { ...box, x: 20, y: 8 });
  const child = add(
    parent,
    { exit: { opacity: 0, animation }, style: { background: '#fff' } },
    { ...box, x: 12, y: 30 },
  );
  const decoder = new RetainedLayerDecoder();
  const corners = (time: number) => {
    paint(time);
    return projectedRects(decoder.decode(batch.frame).commands);
  };
  const before = corners(0);
  expect(before).toHaveLength(8);
  child.beginExit();
  parent.update({ exit });
  corners(0);
  parent.beginExit();
  group.update({});
  expect(corners(20)).toEqual(before.map((v): unknown => expect.closeTo(v, 3)));
  const dx = exit.translateX * 0.5 * scaleX;
  expect(corners(70)).toEqual(
    before.map((v, i): unknown => expect.closeTo(v + dx * (i % 2 ? Math.sin(angle) : Math.cos(angle)), 3)),
  );
});

it.for(['scroll', 'unclip', 'promote', 'in flight'] as const)(
  'only accepted ancestors consume scroll deltas for retained children: %s',
  (change) => {
    const { root, add, painter, batch, frame, paint } = surface(false, 2);
    const area = { style: { overflow: 'scroll' as const } };
    const outer = add(root, area, { x: 0, y: 0, w: 200, h: 140 });
    const inner = add(outer, area, { x: 0, y: 0, w: 120, h: 110 });
    const child = add(
      inner,
      { style: { background: '#f00' }, exit: { opacity: 0, duration: 100 } },
      { x: 0, y: 70, w: 20, h: 12 },
    );
    paint(0);
    expect(child.abs.y).toBe(70);
    if (change === 'in flight') {
      child.beginExit();
      paint(0);
    }
    for (const offset of [12, 20]) {
      outer.scrollY = offset;
      inner.scrollY = 5;
      if (change === 'unclip') inner.update({});
      if (change === 'promote') inner.update({ ...area, layer: true });
      frame.now = offset;
      batch.begin(400, 300, offset / 1000);
      painter.paint(root, frame, true);
      batch.end();
      painter.surface.finish(false);
    }
    inner.update(area);
    if (!child.exiting) child.beginExit();
    paint(25);
    expect(child.abs.y).toBe(45);
    paint(40);
    expect(child.abs.y).toBe(45);
    outer.scrollY = 15;
    inner.scrollY = 2;
    paint(50);
    expect(child.abs.y).toBe(53);
  },
);

it.for(['hidden', 'hovered', 'pressed', 'focused', 'thumb'] as const)(
  'only accepted %s state reaches a retiring ancestor',
  (field) => {
    const { root, add, painter, batch, frame, paint } = surface(false);
    frame.reducedMotion = true;
    const parent = add(root, { exit: { opacity: 0, duration: 100, reducedMotion: 'keep' } });
    const row = add(
      parent,
      {
        style: { background: '#ff0000', overflow: 'scroll' },
        hoverStyle: { background: '#0000ff', borderColor: '#00ff00' },
        pressStyle: { background: '#00ff00' },
      },
      { x: 0, y: 0, w: 100, h: 80 },
    );
    row.contentHeight = 200;
    const toggle = (value: boolean) => {
      if (field === 'thumb') {
        row.scrollY = value ? 30 : 0;
        row.contentHeight = value ? 300 : 200;
      } else row[field] = value;
    };
    const initial = paint(0);
    toggle(true);
    function reject(now: number) {
      frame.now = now;
      painter.measure(root, frame);
      batch.begin(400, 300, now / 1000);
      painter.paint(root, frame, true);
      batch.end();
      painter.surface.finish(false);
    }
    reject(10);
    reject(30);
    expect(parent.beginExit()).toBe(true);
    expect(paint(30).commands).toEqual(initial.commands);
  },
);

it('a rejected unhide cannot expose previously hidden content during withdrawal', () => {
  const { root, add, painter, batch, frame, paint } = surface(false);
  const parent = add(root, { exit: { opacity: 0, duration: 100 } });
  const row = add(parent, button());
  expect(paint(0).commands.length).toBeGreaterThan(0);
  row.hidden = true;
  expect(paint(1).commands).toEqual([]);
  row.hidden = false;
  batch.begin(400, 300, 0);
  painter.paint(root, frame, true);
  batch.end();
  painter.surface.finish(false);
  parent.beginExit();
  expect(paint(2).commands).toEqual([]);
});

it.for(['hovered', 'pressed', 'focused'] as const)(
  'a rejected fade-out preserves an accepted partial %s blend',
  (field) => {
    const { root, add, painter, frame, batch, paint } = surface(false);
    const row = add(root, {
      style: { background: '#ff0000' },
      hoverStyle: { background: '#00ff00' },
      pressStyle: { background: '#0000ff' },
      exit: { opacity: 0, duration: 100 },
    });
    row[field] = true;
    paint(0);
    const shown = paint(30).commands;
    row[field] = false;
    frame.now = 35;
    painter.measure(root, frame);
    frame.now = 400;
    batch.begin(400, 300, 0.4);
    painter.paint(root, frame, true);
    batch.end();
    painter.surface.finish(false);
    expect(row.beginExit()).toBe(true);
    expect(paint(400).commands).toEqual(shown);
    expect(painter.hitList).not.toContain(row);
  },
);

it('reconstructs sibling ranges in order across seeded edits and scrolling', () => {
  const cached = table(true),
    full = table(false);
  const writer = new RangeWriter(5),
    reader = new RangeReader(5);
  let seed = 12345,
    walked = 0,
    referenceWalked = 0,
    bytes = 0,
    raw = 0;
  for (let i = 0; i < 32; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    for (const scene of [cached, full]) {
      nth(scene.rows, seed % 6).cell.update(button(seed & 8 ? '#12abcd' : '#453210'));
      if (i % 4 === 0) scene.scroll.scrollY = seed % 20;
    }
    const expected = full.paint(),
      actual = cached.paint();
    expect(actual.hits).toEqual(expected.hits);
    expect(actual.visible).toEqual(expected.visible);
    expect(cached.painter.visible.filter((n) => n.props.focusable).map((n) => n.id)).toEqual(
      full.painter.visible.filter((n) => n.props.focusable).map((n) => n.id),
    );
    const packet = writer.stage(cached.batch.frame, 1, new Map());
    const serial = reader.accept(packet, new Map(), (frame) => expect([...frame.commands]).toEqual(expected.commands));
    writer.acknowledge(serial);
    bytes += packet.byteLength;
    raw += full.batch.frame.commands.byteLength;
    walked += cached.painter.walked;
    referenceWalked += full.painter.walked;
  }
  expect(walked).toBeLessThan(referenceWalked);
  expect(bytes).toBeLessThan(raw);
});

it('repaints glyphs and pending images while a retained row crosses a nested scissor', () => {
  function setup(cached: boolean) {
    const s = surface(cached);
    const mask = s.add(s.root, { style: { overflow: 'hidden' } }, { x: 3, y: 2, w: 96, h: 64 });
    const scroll = s.add(mask, { style: { overflow: 'scroll' } }, { x: 1, y: 2, w: 95, h: 88 });
    scroll.contentHeight = 310;
    const row = s.add(scroll, button(), { x: 0, y: 73, w: 92, h: 24 });
    s.add(row, { children: 'ready', style: { fontSize: 12 } }, { x: 0, y: 0, w: 64, h: 20 }, 'text');
    s.add(row, { src: 'late' }, { x: 65, y: 0, w: 16, h: 16 }, 'image');
    s.get.mockReturnValue(undefined);
    const moved = cached ? vi.spyOn(s.batch.recording, 'replayMoved') : undefined;
    s.frame.dpr = 1.25;
    return { ...s, scroll, moved };
  }
  const cached = setup(true),
    fresh = setup(false);
  for (const y of [0, 14.5, 33, 34, 75, 103, 30]) {
    for (const s of [cached, fresh]) {
      s.scroll.scrollY = y;
      if (y === 34) {
        s.get.mockReturnValue(texture('live'));
        s.frame.fonts.replace(
          new Font('default', 0, metrics, {
            ...texture('ready'),
            width: metrics.atlas.width,
            height: metrics.atlas.height,
          }),
        );
      }
    }
    const result = cached.paint();
    expect(result).toEqual(fresh.paint());
    if (y === 34 || y === 30) expect(result.resources.map((t) => t.handle)).toEqual(['ready', 'live']);
  }
  expect(cached.moved).not.toHaveBeenCalled();
});
