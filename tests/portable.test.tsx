import { readFile } from 'node:fs/promises';
import { createElement, createRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  Button,
  Dialog,
  ScrollArea,
  TextInput,
  Text,
  View,
  Image,
  DrawOp,
  DRAW_COMMAND_STRIDE,
  createPortableUI,
  createHeadlessHost,
  RecordingRenderer,
  Font,
  FontBook,
  createScrollHandle,
  type TextInputHandle,
  type HostKeyEvent,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';

async function services() {
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const metrics = JSON.parse(await readFile(new URL('../assets/default-font.json', import.meta.url), 'utf8'));
  const fonts = new FontBook();
  fonts.add(
    new Font('default', 0, metrics, {
      handle: 'atlas',
      width: metrics.atlas.width,
      height: metrics.atlas.height,
      bytes: 0,
    }),
  );
  const host = createHeadlessHost({ width: 400, height: 300 });
  const renderer = new RecordingRenderer();
  return { layout, fonts, host, renderer };
}
async function fixture() {
  const owned = await services();
  return { ...owned, ui: createPortableUI(owned) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const key = (value: string): HostKeyEvent & { type: 'keydown' } => ({
  type: 'keydown',
  key: value,
  code: value,
  repeat: false,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  defaultPrevented: false,
  preventDefault() {
    this.defaultPrevented = true;
  },
  stopPropagation() {},
});

describe('canvas scroll thumb', () => {
  async function region(prevent = false, boxNone = false) {
    const { ui, renderer, host } = await fixture();
    const scroll = createScrollHandle();
    let presses = 0;
    let clock = 0;
    vi.spyOn(host.scheduler, 'now').mockImplementation(() => clock);
    const resize = (width: number) =>
      ui.render(
        <ScrollArea
          pointerEvents={boxNone ? 'box-none' : undefined}
          label="Rows"
          scrollHandle={scroll}
          style={{ width, height: 100 }}
        >
          <View
            onPointerDown={prevent ? (e) => e.preventDefault() : undefined}
            onPress={() => presses++}
            style={{ height: 400, width: 200, flexShrink: 0 }}
          />
        </ScrollArea>,
      );
    resize(200);
    await settle();
    ui.frame(0);
    const pointer = (
      type: 'pointermove' | 'pointerdown' | 'pointerup' | 'pointercancel',
      y: number,
      x = 193,
      pointerType = 'mouse',
      timeStamp?: number,
    ) => {
      host.dispatch({
        ...key(''),
        type,
        timeStamp,
        pointerId: 1,
        isPrimary: true,
        pointerType,
        button: 0,
        buttons: 1,
        x,
        y,
      });
    };
    const alpha = () => {
      const { commands } = renderer.frame;
      for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE)
        if (commands[at] === DrawOp.Rect && commands[at + 3] === 8) return commands[at + 8]!;
      return 0;
    };
    return {
      ui,
      scroll,
      pointer,
      alpha,
      resize,
      setTime: (time: number) => {
        clock = time;
      },
      presses: () => presses,
    };
  }
  it('uses the painted outer track when nested scroll indicators overlap', async () => {
    const { ui, host } = await fixture();
    const outer = createScrollHandle(),
      inner = createScrollHandle();
    ui.render(
      <ScrollArea label="Outer" scrollHandle={outer} style={{ width: 200, height: 100 }}>
        <View style={{ height: 400, flexShrink: 0 }}>
          <ScrollArea label="Inner" scrollHandle={inner} style={{ width: 200, height: 100 }}>
            <View style={{ height: 400, flexShrink: 0 }} />
          </ScrollArea>
        </View>
      </ScrollArea>,
    );
    await settle();
    ui.frame(0);
    for (const type of ['pointerdown', 'pointerup'] as const)
      host.dispatch({
        ...key(''),
        type,
        pointerId: 1,
        isPrimary: true,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        x: 193,
        y: 62.5,
      });
    ui.frame(16);
    expect(outer.getSnapshot().offset).toBeCloseTo(200);
    expect(inner.getSnapshot().offset).toBe(0);
    ui.destroy();
  });
  it.each(['pointerup', 'pointercancel'] as const)('releases touch hover on %s without a thumb drag', async (type) => {
    const { ui, pointer, alpha } = await region(true);
    pointer('pointerdown', 10, 50, 'touch');
    pointer('pointermove', 10, 193, 'touch');
    pointer(type, 10, 193, 'touch');
    ui.frame(1200);
    expect(alpha()).toBe(0);
    ui.destroy();
  });
  it('starts idle time on release between distant application frames', async () => {
    const { ui, pointer, alpha, setTime } = await region();
    pointer('pointerdown', 10, 193, 'mouse', 8000000);
    setTime(2000);
    pointer('pointerup', 10, 10, 'mouse', 8002000);
    ui.frame(2100);
    expect(alpha()).toBeGreaterThan(0);
    ui.frame(3100);
    expect(alpha()).toBe(0);
    ui.destroy();
  });
  it('rechecks the stationary mouse after a released track moves', async () => {
    const { ui, pointer, alpha, resize } = await region();
    pointer('pointerdown', 10);
    pointer('pointerup', 10);
    ui.frame(1100);
    expect(alpha()).toBeGreaterThan(0);
    resize(150);
    await settle();
    ui.frame(1200);
    ui.frame(2400);
    expect(alpha()).toBe(0);
    ui.destroy();
  });
  it('respects a box-none scroll region above an interactive child', async () => {
    const { ui, pointer, scroll, presses } = await region(false, true);
    pointer('pointerdown', 62.5);
    pointer('pointerup', 62.5);
    ui.frame(16);
    expect(scroll.getSnapshot().offset).toBe(0);
    expect(presses()).toBe(1);
    ui.destroy();
  });
  it('fades after rest and restores opacity on a new offset', async () => {
    const { ui, scroll, alpha } = await region();
    const full = alpha();
    expect(full).toBeGreaterThan(0);
    ui.frame(500);
    expect(alpha()).toBe(full);
    ui.frame(550);
    expect(alpha()).toBeGreaterThan(0);
    expect(alpha()).toBeLessThan(full);
    ui.frame(1100);
    expect(alpha()).toBe(0);
    scroll.scrollTo(80);
    ui.frame(1200);
    expect(alpha()).toBe(full);
    ui.destroy();
  });
  it('keeps grip across a mouse drag, centers track presses and releases hidden tracks', async () => {
    const { ui, pointer, scroll, alpha, presses } = await region();
    pointer('pointermove', 5);
    ui.frame(1200);
    expect(alpha()).toBeGreaterThan(0);
    pointer('pointerdown', 5);
    pointer('pointermove', 30, 10);
    ui.frame(1210);
    expect(scroll.getSnapshot().offset).toBeCloseTo(100);
    pointer('pointerup', 30, 10);
    pointer('pointerdown', 62.5);
    pointer('pointerup', 62.5);
    ui.frame(1220);
    expect(scroll.getSnapshot().offset).toBeCloseTo(200);
    expect(presses()).toBe(0);
    pointer('pointermove', 10, 20);
    ui.frame(2600);
    expect(alpha()).toBe(0);
    pointer('pointerdown', 20);
    pointer('pointerup', 20);
    expect(presses()).toBe(1);
    ui.destroy();
  });
  it('drops touch hover on release', async () => {
    const { ui, pointer, alpha, scroll } = await region();
    pointer('pointerdown', 62.5, 193, 'touch');
    pointer('pointerup', 62.5, 193, 'touch');
    ui.frame(10);
    expect(scroll.getSnapshot().offset).toBeCloseTo(200);
    ui.frame(1200);
    expect(alpha()).toBe(0);
    ui.destroy();
  });
});
describe('portable UI contract', () => {
  it('fits logical image dimensions independently of raster storage on portable hosts', async () => {
    const owned = await services();
    const ui = createPortableUI({
      ...owned,
      images: {
        bytes: 384 * 128 * 4,
        tick() {},
        invalidate() {},
        dispose() {},
        async preload() {},
        get: () => ({
          handle: 'vector',
          width: 384,
          height: 128,
          logicalWidth: 100,
          logicalHeight: 100,
          bytes: 384 * 128 * 4,
        }),
      },
    });
    try {
      ui.render(<Image src="diagram" style={{ width: 300, height: 100, fit: 'contain' }} />);
      await settle();
      ui.frame(0);
      const commands = owned.renderer.frame.commands;
      const at = Array.from({ length: commands.length / DRAW_COMMAND_STRIDE }, (_, i) => i * DRAW_COMMAND_STRIDE).find(
        (index) => commands[index] === DrawOp.Image,
      )!;
      expect([...commands.slice(at + 1, at + 5)]).toEqual([100, 0, 100, 100]);
      expect([...commands.slice(at + 9, at + 13)]).toEqual([0, 0, 1, 1]);
      expect(ui.frame(16).textureBytes).toBe(384 * 128 * 4);
    } finally {
      ui.destroy();
    }
  });

  it('releases owned services when automatic scheduling fails during creation', async () => {
    const owned = await services();
    const dispose = vi.spyOn(owned.layout, 'dispose');
    owned.host.scheduler.requestFrame = () => {
      throw new Error('scheduler unavailable');
    };
    try {
      expect(() => createPortableUI({ ...owned, autoStart: true })).toThrow('scheduler unavailable');
      expect(dispose).toHaveBeenCalledOnce();
      expect(owned.host.destroyed).toBe(true);
      expect(owned.renderer.destroyed).toBe(true);
    } finally {
      owned.layout.dispose();
      owned.renderer.dispose();
      owned.host.destroy();
    }
  });

  it('releases the tree and services even when cancelling a frame fails', async () => {
    const { ui, host, renderer, layout } = await fixture();
    const dispose = vi.spyOn(layout, 'dispose');
    const ref = createRef<TextInputHandle>();
    ui.render(<TextInput ref={ref} label="Editor" value="text" onValueChange={() => {}} />);
    await settle();
    ui.frame(0);
    expect(ref.current).not.toBeNull();
    ui.start();
    host.scheduler.cancelFrame = () => {
      throw new Error('cancel failed');
    };
    try {
      expect(() => ui.destroy()).toThrow('cancel failed');
      expect(dispose).toHaveBeenCalledOnce();
      expect(ref.current).toBeNull();
      expect(host.destroyed).toBe(true);
      expect(renderer.destroyed).toBe(true);
      expect(() => ui.destroy()).not.toThrow();
    } finally {
      layout.dispose();
      renderer.dispose();
      host.destroy();
    }
  });

  it('renders and activates the same React component without DOM globals', async () => {
    expect(typeof document).toBe('undefined');
    const { ui, host, renderer } = await fixture();
    function Counter() {
      const [count, setCount] = useState(0);
      return (
        <View style={{ width: 300, padding: 12 }}>
          <Text>Count: {count}</Text>
          <Button id="add" label="Add" onPress={() => setCount(count + 1)} />
        </View>
      );
    }
    ui.render(createElement(Counter));
    await new Promise((resolve) => setTimeout(resolve, 0));
    ui.frame(100);
    expect(renderer.frame.commands.length).toBeGreaterThan(0);
    expect(host.semantics.find((node) => node.id === 'add')?.label).toBe('Add');
    host.activate('add');
    await new Promise((resolve) => setTimeout(resolve, 0));
    ui.frame(116);
    expect(JSON.stringify(ui.inspect())).toContain('Count: 1');
    ui.destroy();
    expect(host.semantics).toEqual([]);
    expect(renderer.destroyed).toBe(true);
    expect(ui.isPointerOverUI({ x: 20, y: 20 })).toBe(false);
  });

  it('keeps hit geometry, resources and teardown independent between roots', async () => {
    const a = await fixture(),
      b = await fixture();
    a.ui.render(<View block style={{ width: 80, height: 60 }} />);
    b.ui.render(<View style={{ width: 80, height: 60 }} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    a.ui.frame(100);
    b.ui.frame(100);
    expect(a.ui.isPointerOverUI({ x: 20, y: 20 })).toBe(true);
    expect(b.ui.isPointerOverUI({ x: 20, y: 20 })).toBe(false);
    a.ui.destroy();
    b.ui.frame(116);
    expect(b.renderer.destroyed).toBe(false);
    b.ui.destroy();
  });

  it('routes wheels through shared scrolling and cancels the owned frame loop', async () => {
    const { ui, host, renderer } = await fixture(),
      scroll = createScrollHandle();
    ui.render(
      <ScrollArea label="Items" scrollHandle={scroll} style={{ width: 200, height: 100 }}>
        <View style={{ height: 500, flexShrink: 0 }} />
      </ScrollArea>,
    );
    await settle();
    ui.frame(0);
    const wheel = { ...key(''), type: 'wheel' as const, x: 20, y: 20, deltaX: 0, deltaY: 70, deltaZ: 0, deltaMode: 0 };
    host.dispatch(wheel);
    ui.frame(16);
    expect(wheel.defaultPrevented).toBe(true);
    expect(scroll.getSnapshot().offset).toBe(70);
    host.resize(200, 100, 2);
    ui.start();
    host.tick(32);
    expect(renderer.frame.width).toBe(400);
    ui.destroy();
    host.tick(48);
    expect(renderer.frame.commands.length).toBe(0);
  });

  it('traps modal focus, suppresses background actions and restores the opener', async () => {
    const { ui, host } = await fixture();
    let presses = 0;
    function Scene() {
      const [open, setOpen] = useState(false);
      return (
        <View>
          <Button id="open" label="Open" onPress={() => setOpen(true)} />
          <Button id="background" label="Background" onPress={() => presses++} />
          <Dialog label="Dialog" open={open} onOpenChange={setOpen}>
            <Button id="close" label="Close" onPress={() => setOpen(false)} />
          </Dialog>
        </View>
      );
    }
    ui.render(<Scene />);
    await settle();
    ui.frame(0);
    host.activate('open');
    ui.frame(16);
    expect(host.focused).toBe(host.semantics.find((n) => n.id === 'close')?.key);
    host.activate('background');
    expect(presses).toBe(0);
    host.dispatch(key('Tab'));
    expect(host.focused).toBe(host.semantics.find((n) => n.id === 'close')?.key);
    host.dispatch(key('Escape'));
    await settle();
    ui.frame(32);
    expect(host.focused).toBe(host.semantics.find((n) => n.id === 'open')?.key);
    ui.destroy();
  });

  it('preserves editor identity, controlled values and external resets during composition', async () => {
    const { ui, host } = await fixture();
    const ref = createRef<TextInputHandle>();
    const changes: string[] = [];
    let replace: (value: string) => void = () => {};
    function Scene() {
      const [value, setValue] = useState('start');
      replace = setValue;
      return (
        <TextInput
          ref={ref}
          id="editor"
          label="Editor"
          value={value}
          onValueChange={(v) => {
            changes.push(v);
            setValue(v);
          }}
        />
      );
    }
    ui.render(<Scene />);
    await settle();
    ui.frame(0);
    const handle = ref.current,
      id = host.semantics.find((n) => n.id === 'editor')!.key;
    host.dispatch({ type: 'edit', key: id, value: 'draft', composing: true });
    replace('reset');
    await settle();
    host.dispatch({ type: 'edit', key: id, value: 'later draft', composing: true });
    expect(host.semantics.find((n) => n.key === id)?.editor?.value).toBe('later draft');
    host.dispatch({ type: 'compositionend', key: id, value: 'final' });
    expect(changes).toEqual(['draft']);
    expect(host.semantics.find((n) => n.key === id)?.editor?.value).toBe('reset');
    host.dispatch({ type: 'edit', key: id, value: 'accepted', composing: false });
    host.dispatch({ type: 'compositionend', key: id, value: 'accepted' });
    expect(changes).toEqual(['draft', 'accepted']);
    expect(ref.current).toBe(handle);
    host.resize(0, 0);
    ui.frame(16);
    expect(ref.current?.focus()).toBe(false);
    expect(host.semantics.find((n) => n.key === id)?.hidden).toBe(true);
    host.resize(400, 300);
    ui.frame(32);
    expect(ref.current).toBe(handle);
    ui.destroy();
    expect(ref.current).toBeNull();
  });

  it('restores the original opener when all nested dialogs unmount together', async () => {
    const { ui, host } = await fixture();
    function Scene() {
      const [depth, setDepth] = useState(0);
      return (
        <View>
          <Button id="open" label="Open" onPress={() => setDepth(1)} />
          <Dialog open={depth > 0} label="Outer" onOpenChange={() => setDepth(0)}>
            <Button id="inner" label="Inner" onPress={() => setDepth(2)} />
            <Dialog open={depth > 1} label="Inner dialog" onOpenChange={() => setDepth(1)}>
              <Button id="all" label="Close all" onPress={() => setDepth(0)} />
            </Dialog>
          </Dialog>
        </View>
      );
    }
    ui.render(<Scene />);
    await settle();
    ui.frame(0);
    host.activate('open');
    ui.frame(16);
    host.activate('inner');
    ui.frame(32);
    expect(host.focused).toBe(host.semantics.find((n) => n.id === 'all')?.key);
    host.activate('all');
    ui.frame(48);
    expect(host.focused).toBe(host.semantics.find((n) => n.id === 'open')?.key);
    ui.destroy();
  });
});

it('times position separately from opacity and respects reduced motion', async () => {
  const { ui, renderer } = await fixture();
  async function move(target: number) {
    ui.render(
      <View
        transition={{ translateX: { duration: 100, curve: 'linear' } }}
        style={{ width: 50, height: 50, background: '#fff', translateX: target, opacity: target ? 0.5 : 1 }}
      />,
    );
    await settle();
  }
  await move(0);
  ui.frame(0);
  await move(100);
  ui.frame(10);
  ui.frame(60);
  expect(renderer.frame.commands[1]).toBeCloseTo(50);
  expect(renderer.frame.commands[8]).toBeCloseTo(0.5);
  ui.setReducedMotion(true);
  ui.frame(65);
  expect(renderer.frame.commands[1]).toBe(100);
  ui.destroy();
});

it('uses the host curve and duration scale for platform transitions', async () => {
  const owned = await services();
  const ui = createPortableUI({
    ...owned,
    motion: { duration: 100, curve: [0, 0, 1, 1], reducedMotion: false, animationScale: 2 },
  });
  for (const target of [0, 100]) {
    ui.render(<View transition="platform" style={{ width: 50, height: 50, background: '#fff', translateX: target }} />);
    await settle();
    ui.frame(target);
  }
  ui.frame(200);
  expect(owned.renderer.frame.commands[1]).toBeCloseTo(50);
  ui.destroy();
});
