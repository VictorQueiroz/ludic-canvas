import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { Font, FontBook } from '../src/gfx/font.ts';
import { RetainedLayerDecoder } from '../src/platform/layer-decoder.ts';
import { DRAW_COMMAND_STRIDE as stride, DrawOp } from '../src/platform/draw-ops.ts';
import { RecordingRenderer } from '../src/platform/commands.ts';
import type { TextureResource } from '../src/platform/contracts.ts';
import { HostNode, type RuntimeContext, type Box } from '../src/runtime/nodes.ts';
import { Painter, type PaintFrame } from '../src/runtime/paint.ts';
import type { AnyProps, HostType } from '../src/runtime/types.ts';

const metrics = JSON.parse(readFileSync(new URL('../assets/default-font.json', import.meta.url), 'utf8'));
const texture = (handle: string): TextureResource => ({ width: 8, height: 8, bytes: 256, handle });
function surface(cached = true, version: 1 | 2 = 1) {
  const painter = new Painter(),
    batch = new RecordingRenderer({ version });
  if (!cached) Object.defineProperty(batch, 'recording', { value: undefined });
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
      visible: painter.visible.map((n) => [n.id, { ...n.abs }, n.clip, n.paintedOpacity, n.paintedScrollY]),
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

function table(cached: boolean) {
  const s = surface(cached);
  const chrome = s.add(s.root, button());
  s.add(chrome, button());
  const scroll = s.add(s.root, { style: { overflow: 'scroll' } }, { x: 0, y: 0, w: 200, h: 100 });
  scroll.contentHeight = 300;
  const rows = Array.from({ length: 6 }, (_, i) => {
    const row = s.add(scroll, button(), { x: 0, y: 20 * i, w: 200, h: 20 });
    const cell = s.add(row, button('#00ff00'), { x: 80, y: 0, w: 100, h: 20 });
    return { row, cell };
  });
  return { ...s, scroll, rows };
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
      const stack = [[0, 0]];
      const absolute: number[] = [];
      for (let i = 0; i < commands.length; i += stride) {
        const op = commands[i]!,
          [dx, dy] = stack.at(-1)!;
        if (op === DrawOp.LayerOpen) stack.push([dx! + commands[i + 2]!, dy! + commands[i + 3]!]);
        else if (op === DrawOp.LayerClose) stack.pop();
        else {
          const row = [...commands.slice(i, i + stride)];
          if (op !== DrawOp.Clip || row[1]) {
            const at = op === DrawOp.Clip ? 2 : 1;
            row[at] = row[at]! + dx!;
            row[at + 1] = row[at + 1]! + dy!;
            if (op === DrawOp.Line) {
              row[3] = row[3]! + dx!;
              row[4] = row[4]! + dy!;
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
    expect(retained(layer, x)).toEqual({ ...expected, absolute: expected.absolute.map((v) => expect.closeTo(v, 4)) });
  }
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
      expect(a.rows[2]!.cell.abs.y).toBe(20);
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
  for (const s of [a, b]) s.rows[1]!.row.hidden = true;
  check();
  for (const s of [a, b]) {
    const { cell, row } = s.rows[1]!;
    cell.update(button('#993333'));
    row.hidden = false;
    s.rows[4]!.row.append(cell);
    s.rows[3]!.row.update({ ...button(), zIndex: 22 });
  }
  check();
  check();
  for (const s of [a, b]) s.rows[4]!.cell.update({ style: { background: '#888888' } });
  check();
});

it('falls back across nonrecorded passes and protects input when the clip changes', () => {
  const a = table(true),
    b = table(false);
  expect(a.paint()).toEqual(b.paint());
  for (const s of [a, b]) s.frame.nativeScrolling = new Set([s.scroll]);
  expect(a.paint()).toEqual(b.paint());
  expect(a.painter.walked).toBe(a.painter.visible.length);
  for (const s of [a, b]) {
    s.frame.nativeScrolling = undefined;
    s.scroll.update({ style: { overflow: 'hidden', translateY: 10 } });
  }
  expect(a.paint()).toEqual(b.paint());
  expect(a.painter.walked).toBe(a.painter.visible.length);
});

for (let seed = 1; seed <= 12; seed++)
  it('matches complete traversal over 60 mutations: seed ' + seed, () => {
    let state = seed;
    const roll = (n: number) => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * n);
    };
    const a = table(true),
      b = table(false);
    for (let i = 0; i < 60; i++) {
      const which = roll(6),
        op = roll(15),
        v = roll(90),
        on = v % 2 === 1;
      for (const s of [a, b]) {
        const { row, cell } = s.rows[which]!;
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
        }
      }
      expect(a.paint(), 'iteration ' + i).toEqual(b.paint());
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
  expect(painter.walked).toBe(2);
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
