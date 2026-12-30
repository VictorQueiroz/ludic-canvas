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
  withAnimation,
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

it('animates only transaction changes with explicit per-property overrides', async () => {
  const { ui, renderer } = await fixture();
  let set!: (value: number) => void;
  function Item() {
    const [value, update] = useState(0);
    set = update;
    return (
      <View
        transition={{ opacity: 0 }}
        style={{ width: 20, height: 20, background: '#fff', translateX: value, opacity: value ? 0.5 : 1 }}
      />
    );
  }
  ui.render(<Item />);
  await settle();
  ui.frame(0);
  expect(
    withAnimation({ duration: 100, curve: 'linear' }, () => {
      set(100);
      return 'done';
    }),
  ).toBe('done');
  ui.frame(10);
  ui.frame(60);
  expect(renderer.frame.commands[1]).toBeCloseTo(50);
  expect(renderer.frame.commands[8]).toBeCloseTo(0.5);
  expect(() =>
    withAnimation(300, () => {
      throw new Error('aborted');
    }),
  ).toThrow('aborted');
  set(200);
  await settle();
  ui.frame(70);
  expect(renderer.frame.commands[1]).toBe(200);
  ui.destroy();
});

it('does not assign transaction timing to later updates before paint', async () => {
  const { ui, renderer } = await fixture();
  let move!: (value: number) => void;
  let fade!: (value: number) => void;
  function Item() {
    const [x, setX] = useState(0);
    const [alpha, setAlpha] = useState(1);
    move = setX;
    fade = setAlpha;
    return <View style={{ width: 20, height: 20, background: '#fff', translateX: x, opacity: alpha }} />;
  }
  ui.render(<Item />);
  await settle();
  ui.frame(0);
  withAnimation({ duration: 100, curve: 'linear' }, () => move(100));
  fade(0.25);
  await settle();
  ui.frame(10);
  ui.frame(60);
  expect(renderer.frame.commands[1]).toBeCloseTo(50);
  expect(renderer.frame.commands[8]).toBeCloseTo(0.25);
  withAnimation(200, () => move(300));
  move(10);
  await settle();
  ui.frame(80);
  expect(renderer.frame.commands[1]).toBe(10);
  ui.destroy();
});

it('keeps earlier synchronous input updates outside a transaction', async () => {
  const { ui, host, renderer } = await fixture();
  function Item() {
    const [x, move] = useState(0);
    const [alpha, fade] = useState(1);
    return (
      <View
        id="trigger"
        role="button"
        label="Move"
        onPress={() => {
          move(100);
          withAnimation({ duration: 100, curve: 'linear' }, () => fade(0.5));
        }}
        style={{ width: 20, height: 20, background: '#fff', translateX: x, opacity: alpha }}
      />
    );
  }
  ui.render(<Item />);
  await settle();
  ui.frame(0);
  host.activate('trigger');
  ui.frame(10);
  ui.frame(60);
  expect(renderer.frame.commands[1]).toBe(100);
  expect(renderer.frame.commands[8]).toBeCloseTo(0.75);
  ui.destroy();
});

it('retains an explicit motion policy across transaction frames', async () => {
  const { ui, renderer } = await fixture();
  let move!: (x: number) => void;
  function Item() {
    const [x, set] = useState(0);
    move = set;
    return <View style={{ width: 20, height: 20, background: '#fff', translateX: x }} />;
  }
  ui.render(<Item />);
  await settle();
  ui.frame(0);
  ui.setReducedMotion(true);
  withAnimation({ duration: 100, curve: 'linear', reducedMotion: 'keep' }, () => move(100));
  ui.frame(10);
  ui.frame(60);
  expect(renderer.frame.commands[1]).toBeCloseTo(50);
  withAnimation(500, () => move(200));
  ui.frame(65);
  expect(renderer.frame.commands[1]).toBe(200);
  ui.destroy();
});

it('retains a completed autoreversing transaction under reduced motion', async () => {
  const { ui, renderer } = await fixture();
  let move!: (x: number) => void;
  function Item() {
    const [x, set] = useState(0);
    move = set;
    return <View style={{ width: 20, height: 20, background: '#fff', translateX: x }} />;
  }
  ui.render(<Item />);
  await settle();
  ui.frame(0);
  ui.setReducedMotion(true);
  withAnimation({ duration: 100, curve: 'linear', repeat: 1, autoreverse: true, reducedMotion: 'keep' }, () =>
    move(100),
  );
  ui.frame(10);
  for (const now of [210, 220, 240]) {
    ui.frame(now);
    expect(renderer.frame.commands[1]).toBe(0);
  }
  move(50);
  await settle();
  ui.frame(250);
  expect(renderer.frame.commands[1]).toBe(50);
  ui.destroy();
});
