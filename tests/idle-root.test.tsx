import { nativeImages } from '../src/platform/native-images.ts';
import { test, expect, vi } from 'vitest';
import { useAnimatedValue, createScrollHandle, DrawOp, Image, Text, View, type PortableImages } from '../src/core.ts';
import { NativeScrollPresentation } from '../src/platform/native-scroll.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { nth } from './support/narrow.ts';

const card = (background = '#ff0000') => <View style={{ width: 50, height: 50, background }} />;

test('only retaining roots skip draws, and a busy host can postpone only maintenance', async ({ onTestFinished }) => {
  let busy = true;
  const defer = vi.fn(() => busy);
  const ui = createMotionHarness({ retainFrame: true, deferQuietPaint: defer });
  const ordinary = createMotionHarness();
  onTestFinished(ui.destroy);
  onTestFinished(ordinary.destroy);
  const first = await ui.render(card());
  const other = await ordinary.render(card());
  expect(ordinary.advance(10)).not.toBe(other);
  const calculate = vi.spyOn(ui.layout, 'calculate');
  expect(ui.advance(999)).toBe(first);
  expect(defer).not.toHaveBeenCalled();
  expect(ui.advance(1)).toBe(first);
  expect(calculate).not.toHaveBeenCalled();
  const changed = await ui.render(card('#00ff00'));
  expect(changed).not.toBe(first);
  expect(changed.commands).not.toEqual(first.commands);
  expect(ui.advance(1000)).toBe(changed);
  busy = false;
  const next = ui.advance(1);
  expect(next).not.toBe(changed);
  expect(next.commands).toEqual(changed.commands);
  expect(ui.root.frame().drawCalls).toBe(0);
});

test('text, selection, input and root settings wake a retained surface', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true, reducedMotion: true });
  onTestFinished(ui.destroy);
  const row = (label: string, selected: boolean) => (
    <View focusable id="row" role="option" selected={selected} style={{ background: '#ff0000' }}>
      <Text>{label}</Text>
    </View>
  );
  const first = await ui.render(row('A', false));
  expect(ui.advance(1)).toBe(first);
  const renamed = await ui.render(row('AB', false));
  expect(commands(renamed, DrawOp.Glyph)).toHaveLength(2);
  const selected = await ui.render(row('AB', true));
  expect(ui.host.semantics.find((n) => n.id === 'row')).toMatchObject({ label: 'AB', selected: true });
  expect(ui.root.focus('row')).toBe(true);
  const focused = ui.advance(1);
  expect(focused).not.toBe(selected);
  expect(commands(focused, DrawOp.Ring)).toHaveLength(1);
  ui.host.dispatch({ type: 'blur' });
  expect(commands(ui.advance(1), DrawOp.Ring)).toHaveLength(0);
  ui.root.setTheme({ textColor: '#00ff00' });
  const themed = ui.advance(1);
  expect([...nth(commands(themed, DrawOp.Glyph), 0).slice(5, 9)]).toEqual([0, 1, 0, 1]);
  ui.root.setTextScale(2);
  expect(ui.advance(1).commands).not.toEqual(themed.commands);
});

test('keeps animated children live, then reuses the settled frame', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const move = (translateX: number) => (
    <View>
      <View transition={100} style={{ translateX, background: '#ff0000' }} />
    </View>
  );
  await ui.render(move(0));
  const start = await ui.render(move(100));
  expect(ui.advance(50)).not.toBe(start);
  const final = ui.advance(50);
  expect(nth(commands(final, DrawOp.Rect), 0)[1]).toBe(100);
  expect(ui.advance(1)).toBe(final);
});

test('scroll commands and host movement wake retained content independently', async ({ onTestFinished }) => {
  let offset = 0;
  const presentation = new NativeScrollPresentation(
    () => {},
    () => offset,
    (_id, next) => {
      offset = next;
    },
  );
  const ui = createMotionHarness({ retainFrame: true, presentation });
  onTestFinished(ui.destroy);
  const handle = createScrollHandle();
  await ui.render(
    <View scrollHandle={handle} style={{ width: 100, height: 100, overflow: 'scroll' }}>
      <View style={{ height: 500, background: '#ff0000' }} />
    </View>,
  );
  const attached = ui.advance(1);
  expect(handle.getSnapshot().mode).toBe('native');
  expect(ui.advance(1)).toBe(attached);
  handle.scrollTo(42);
  const moved = ui.advance(1);
  expect(moved).not.toBe(attached);
  expect(handle.getSnapshot().offset).toBe(42);
  offset = 84;
  expect(ui.advance(1)).not.toBe(moved);
  expect(handle.getSnapshot().offset).toBe(84);
});

test('wakes on subpixel resize, scale, resume and clock reversal', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const first = await ui.render(card());
  ui.host.resize(400.1, 300);
  const resized = ui.advance(40);
  expect(resized).not.toBe(first);
  ui.host.resize(400.1, 300, 2);
  const scaled = ui.advance(1);
  expect(scaled).not.toBe(resized);
  ui.host.resize(0, 0);
  ui.root.frame();
  ui.host.resize(400.1, 300, 2);
  const resumed = ui.advance(1);
  expect(resumed).not.toBe(scaled);
  expect(ui.advance(20)).toBe(resumed);
  ui.root.frame(50);
  expect(ui.renderer.frame).not.toBe(resumed);
});

test('polls image readiness and never assumes a silent provider has immutable pixels', async ({ onTestFinished }) => {
  let revision = 0;
  const resource = { width: 2, height: 2, handle: 1, bytes: 16 };
  const images: PortableImages = {
    bytes: 16,
    get revision() {
      return revision;
    },
    get: () => (revision ? resource : undefined),
    tick() {},
    dispose() {},
    invalidate() {},
    async preload() {},
  };
  const ui = createMotionHarness({ retainFrame: true, images });
  onTestFinished(ui.destroy);
  const empty = await ui.render(<Image src="icon" />);
  expect(ui.advance(1)).toBe(empty);
  revision++;
  const loaded = ui.advance(1);
  expect(loaded.resources).toContain(resource);
  expect(ui.advance(1)).toBe(loaded);
  revision++;
  expect(ui.advance(1)).not.toBe(loaded);
  ui.root.invalidateImages();
  const invalidated = ui.renderer.frame;
  expect(ui.advance(1)).not.toBe(invalidated);
  const legacy = createMotionHarness({ retainFrame: true, images: { ...images, revision: undefined } });
  onTestFinished(legacy.destroy);
  const original = await legacy.render(<Image src="icon" />);
  expect(legacy.advance(1)).not.toBe(original);
});

test('observes only submitted frames and wakes on scroll commands from the observer', async ({ onTestFinished }) => {
  const handle = createScrollHandle();
  const frames: import('../src/core.ts').FrameMetrics[] = [];
  const ui = createMotionHarness({
    retainFrame: true,
    observer: {
      frame(metrics) {
        frames.push(metrics);
        if (metrics.update === 1) handle.scrollTo(50);
      },
    },
  });
  onTestFinished(ui.destroy);
  await ui.render(
    <View scrollHandle={handle} style={{ height: 80, overflow: 'scroll' }}>
      <View style={{ height: 500, background: '#ff0000' }} />
    </View>,
  );
  const moved = ui.advance(1);
  expect(ui.advance(1)).toBe(moved);
  expect(frames.map(({ update, regions }) => [update, regions[0]?.offset])).toEqual([
    [1, 0],
    [2, 50],
  ]);
});

test('a command issued while postponing maintenance reaches that same frame', async ({ onTestFinished }) => {
  const handle = createScrollHandle();
  const ui = createMotionHarness({
    retainFrame: true,
    deferQuietPaint() {
      handle.scrollTo(32);
      return true;
    },
  });
  onTestFinished(ui.destroy);
  await ui.render(
    <View scrollHandle={handle} style={{ width: 80, height: 30, overflow: 'scroll' }}>
      <View style={{ height: 100, background: '#ff0000' }} />
    </View>,
  );
  ui.advance(1000);
  expect(handle.getSnapshot().offset).toBe(32);
});

test('a failed submission must be retried even if the next call has the same clock and inputs', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  await ui.render(card());
  const submit = vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw new Error('failed submit');
  });
  expect(() => ui.advance(1000)).toThrow(/failed submit/);
  ui.frame();
  expect(submit).toHaveBeenCalledTimes(2);
  ui.frame();
  expect(submit).toHaveBeenCalledTimes(2);
});

test('replacing an atlas redraws the same text, and native image releases and pending vectors wake the root', async ({
  onTestFinished,
}) => {
  let ready = false;
  const tile = { handle: 9, width: 4, height: 4, bytes: 64 };
  const images = nativeImages(
    1,
    {
      loadImage: () => tile,
      releaseImage() {},
      createImage: () => tile,
      loadVector: () => (ready ? { ...tile, cachedBytes: 64 } : undefined),
    },
    { vectors: { icon: { path: 'icon.svg', mask: false } } },
  );
  const ui = createMotionHarness({ retainFrame: true, images });
  onTestFinished(ui.destroy);
  const initial = await ui.render(<Text>Hello</Text>);
  const alternate = createMotionHarness();
  onTestFinished(alternate.destroy);
  const font = alternate.fonts.get('default');
  ui.fonts.replace(font);
  const refreshed = ui.advance(1);
  expect(refreshed.resources[0]).toBe(font.texture);
  expect(refreshed.resources[0]).not.toBe(initial.resources[0]);
  const pixel = images.create(new Uint8Array(64), 4, 4);
  const pixels = await ui.render(<Image src={pixel} />);
  expect(ui.advance(1)).toBe(pixels);
  images.release(pixel);
  expect(ui.advance(1).resources).toHaveLength(0);
  const pending = await ui.render(<Image src="icon" />);
  expect(pending.resources).toHaveLength(0);
  ready = true;
  const loaded = ui.advance(1);
  expect(loaded.resources[0]?.handle).toBe(9);
  expect(ui.advance(1)).toBe(loaded);
});

test('host input wakes only its own root and explicit frame timestamps do not read the profiling clock', async ({
  onTestFinished,
}) => {
  const first = createMotionHarness({ retainFrame: true });
  const second = createMotionHarness({ retainFrame: true });
  onTestFinished(first.destroy);
  onTestFinished(second.destroy);
  const before = await first.render(card());
  const other = await second.render(card());
  const clock = vi.spyOn(first.host.scheduler, 'now');
  first.host.dispatch({ type: 'pointermove', x: 200, y: 200 });
  first.root.frame(1);
  second.root.frame(1);
  expect(first.renderer.frame).not.toBe(before);
  expect(second.renderer.frame).toBe(other);
  first.root.frame(2);
  expect(clock).not.toHaveBeenCalled();
  first.destroy();
  expect(() => first.root.frame(3)).toThrow(/destroyed/);
});

test('a layout backend without a reuse guarantee still calculates on every tick', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true, deferQuietPaint: () => true });
  onTestFinished(ui.destroy);
  Object.defineProperty(ui.layout, 'canReuseLayout', { value: undefined });
  const first = await ui.render(card());
  const calculate = vi.spyOn(ui.layout, 'calculate');
  const next = ui.advance(10);
  expect(calculate).toHaveBeenCalledOnce();
  expect(next).not.toBe(first);
});

test('retaining roots wake on a binding snap or animation and sleep when it settles', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  let value!: ReturnType<typeof useAnimatedValue>;
  function Bar() {
    value = useAnimatedValue(0);
    return <View style={{ width: 40, height: 20, background: '#fff', translateX: value.linear(2) }} />;
  }
  const first = await ui.render(<Bar />);
  expect(ui.advance(1)).toBe(first);
  value.snapTo(4);
  const snapped = ui.advance(0);
  expect(commands(snapped, DrawOp.Rect)[0]?.[1]).toBe(8);
  expect(ui.advance(1)).toBe(snapped);
  const done = value.animateTo(14, { type: 'timing', duration: 100, curve: 'linear' });
  expect(commands(ui.advance(50), DrawOp.Rect)[0]?.[1]).toBe(18);
  const last = ui.advance(50);
  expect(commands(last, DrawOp.Rect)[0]?.[1]).toBe(28);
  await done;
  expect(ui.advance(1)).toBe(last);
});

test('defers quiet reuse until a stepped property transition settles', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true, deferQuietPaint: () => true });
  onTestFinished(ui.destroy);
  const move = (translateX: number) => (
    <View
      transition={{ translateX: { duration: 1000, curve: { steps: 2 } } }}
      style={{ translateX, background: '#ff0000' }}
    />
  );
  await ui.render(move(0));
  ui.advance(24.1);
  const start = await ui.render(move(40));
  const before = ui.advance(499);
  expect(before).not.toBe(start);
  expect(nth(commands(before, DrawOp.Rect), 0)[1]).toBe(0);
  expect(nth(commands(ui.advance(1), DrawOp.Rect), 0)[1]).toBe(20);
  const final = ui.advance(500);
  expect(nth(commands(final, DrawOp.Rect), 0)[1]).toBe(40);
  expect(ui.advance(1)).toBe(final);
});
