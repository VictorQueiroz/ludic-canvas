import { Batch, Kind, Record, Value } from '../src/runtime/engine/wire.ts';
import { nativeSemantics } from '../src/platform/native-semantics.ts';
import { semantics } from '../tools/engine/schema.ts';
import { rectsOneByOne } from '../src/platform/commands.ts';
import { TextBatch, TextBatchHandle, type NativeTextProvider } from '../src/core.ts';
import { readFile } from 'node:fs/promises';
import { createElement, createRef, useLayoutEffect, useState, StrictMode } from 'react';
import assert from 'node:assert/strict';
import { describe, expect, it, vi, test } from 'vitest';
import {
  defaultPlatformMotion,
  type PlatformMotion,
  Button,
  VirtualList,
  createVirtualListHandle,
  type VirtualItemState,
  Dialog,
  ScrollArea,
  TextInput,
  Text,
  View,
  Image,
  DrawOp,
  RectBatch,
  DRAW_COMMAND_STRIDE,
  createPortableUI,
  useAnimatedValue,
  createTimeline,
  animate,
  ManualClock,
  withAnimation,
  createHeadlessHost,
  RecordingRenderer,
  Font,
  FontBook,
  createScrollHandle,
  type NodeHandle,
  type TextInputHandle,
  type HostKeyEvent,
  type UIPointerEvent,
} from '../src/core.ts';
import { MotionPreferences } from '../src/runtime/motion-preferences.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { exactly, last, nth } from './support/narrow.ts';
import { present } from '../src/present.ts';
import { defaultMetrics } from './support/json.ts';

async function services() {
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const metrics = defaultMetrics();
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
// Decode against the wire schema, independently of the producer's field extractor.
function semanticReceiver() {
  const tags = new Map<number, { path: string; name: string }>();
  for (const [path, start, , names] of semantics)
    names.split(' ').forEach((name, i) => tags.set(start + i, { path, name }));
  type Scalar = string | boolean | number;
  const rows = new Map<number, { index: number; fields: Map<number, Scalar> }>();
  const receive = vi.fn((packet: ArrayBuffer) => {
    const view = new DataView(packet);
    let at = Batch.size;
    for (let i = 0; i < Batch.count(view, 0); i++) {
      const kind = Record.kind(view, at),
        id = Record.id(view, at),
        tag = Record.key(view, at);
      const start = at + Record.size,
        end = at + Record.bytes(view, at);
      if (kind === Kind.SemanticReset) rows.clear();
      else if (kind === Kind.Remove) assert.ok(rows.delete(id));
      else if (kind === Kind.Insert)
        rows.set(id, { index: tag, fields: rows.get(id)?.fields ?? new Map<number, Scalar>() });
      else {
        assert.equal(kind, Kind.Update);
        const { fields } = present(rows.get(id), 'inserted row');
        const value = Record.value(view, at);
        if (value === Value.Clear) fields.delete(tag);
        else if (value === Value.Boolean) fields.set(tag, Boolean(view.getUint8(start)));
        else if (value === Value.Number) fields.set(tag, view.getFloat64(start, true));
        else {
          assert.equal(value, Value.String);
          let text = '';
          for (let j = start; j < end; j += 2) text += String.fromCharCode(view.getUint16(j, true));
          fields.set(tag, text);
        }
      }
      at = end;
    }
    assert.equal(at, packet.byteLength);
  });
  const tree = () =>
    Array.from(rows, ([key, { index, fields }]) => ({ key, index, fields }))
      .sort((a, b) => a.index - b.index)
      .map(({ key, index, fields }, i) => {
        assert.equal(index, i);
        const entries = Array.from(fields, ([tag, value]) => ({ ...present(tags.get(tag), 'semantic field'), value }));
        const group = (path: string) =>
          Object.fromEntries(entries.filter((f) => f.path === path).map((f) => [f.name, f.value]));
        const clip = group('clip'),
          editor = group('editor');
        return {
          key,
          ...group(''),
          clip: Object.keys(clip).length ? clip : undefined,
          editor: Object.keys(editor).length
            ? {
                ...editor,
                textStyle: group('editor.textStyle'),
                foreground: Object.values(group('editor.foreground')),
              }
            : undefined,
        };
      });
  return { receive, tree, sync: nativeSemantics(receive) };
}

test('binary semantic mirrors track two independent portable roots through removal and recovery', async () => {
  const a = await fixture(),
    b = await fixture();
  const first = semanticReceiver(),
    second = semanticReceiver();
  const editor = (value: string) => (
    <TextInput key="field" id="field" label="Field" value={value} onValueChange={() => {}} />
  );
  const action = (disabled: boolean) => (
    <Button key="action" id="action" label="Action" disabled={disabled} onPress={() => {}} />
  );
  withAnimation(0, () => b.ui.render(editor('other')));
  b.ui.frame(0);
  second.sync(b.host.semantics);
  const other = second.tree();
  expect(other).toHaveLength(1);
  expect(other).toEqual(b.host.semantics);
  const compare = () => {
    first.sync(a.host.semantics);
    expect(first.tree()).toEqual(a.host.semantics);
    second.sync(b.host.semantics);
    expect(second.tree()).toEqual(b.host.semantics);
    expect(second.tree()).toEqual(other);
    expect(second.receive).toHaveBeenCalledTimes(1);
  };
  let time = 0;
  const step = (children: React.ReactNode, width = 300) => {
    withAnimation(0, () => a.ui.render(<View style={{ width, height: 150, overflow: 'hidden' }}>{children}</View>));
    a.ui.frame(time++);
    compare();
  };
  const edited = editor('Ada 👩‍💻');
  step([editor('start'), action(false)]);
  step([editor('start'), action(false)]);
  expect(first.receive).toHaveBeenCalledTimes(1);
  step([edited, action(false)]);
  const field = nth(a.host.semantics, 0);
  expect(field.editor?.value).toBe('Ada 👩‍💻');
  step([action(false), edited]);
  expect(nth(a.host.semantics, 1).key).toBe(field.key);
  step([action(false), edited], 180);
  expect(nth(a.host.semantics, 1).clip?.w).toBe(180);
  step([action(true), edited], 180);
  expect(nth(a.host.semantics, 0).disabled).toBe(true);
  expect(a.ui.focus('field')).toBe(true);
  expect(a.host.focused).toBe(field.key);
  compare();
  step([action(true)], 180);
  expect(a.host.semantics.some((n) => n.editor)).toBe(false);
  const reset = () => {
    const calls = first.receive.mock.calls;
    const count = calls.length;
    compare();
    expect(calls).toHaveLength(count + 1);
    expect(Record.kind(new DataView(last(calls)[0]), Batch.size)).toBe(Kind.SemanticReset);
  };
  first.sync.invalidate();
  reset();
  first.receive.mockImplementationOnce(() => {
    throw new Error('not delivered');
  });
  const before = first.tree();
  expect(() => step([action(false)])).toThrow('not delivered');
  expect(first.tree()).toEqual(before);
  expect(second.tree()).toEqual(other);
  reset();
  a.ui.destroy();
  b.ui.frame(time);
  compare();
  expect(first.tree()).toEqual([]);
  b.ui.destroy();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A timer can run before React commits the new tree. Wait for that exact
// render without advancing the host clock or painting an extra frame.
function Committed({ children, ready }: { children: React.ReactNode; ready: () => void }) {
  useLayoutEffect(ready, [ready]);
  return children;
}
function renderCommitted(ui: ReturnType<typeof createPortableUI>, element: React.ReactNode) {
  return new Promise<void>((ready) => ui.render(<Committed ready={ready}>{element}</Committed>));
}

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

describe('retained View placement', () => {
  it('promotes and blends hover and press axes, rotation and pivots', async () => {
    const owned = await services();
    const renderer = new RecordingRenderer({ version: 2 });
    const ui = createPortableUI({ ...owned, renderer, reducedMotion: true });
    await renderCommitted(
      ui,
      <View
        style={{ width: 80, height: 80, background: '#fff' }}
        hoverStyle={{ scaleX: 2, rotate: 0.25, anchorX: 0.25 }}
        pressStyle={{ scaleY: 3, rotate: 0.5, anchorY: 0.75 }}
        onPress={() => {}}
      />,
    );
    ui.frame();
    expect(renderer.frame.commands[0]).toBe(DrawOp.LayerOpen);
    const pointer = { ...key(''), x: 40, y: 40, pointerId: 1, pointerType: 'mouse', button: 0 } as const;
    owned.host.dispatch({ ...pointer, type: 'pointermove', buttons: 0 });
    ui.frame();
    expect(Array.from(renderer.frame.commands.slice(6, 14))).toEqual([0.25, 0.5, 1, 0, 0, 2, 1, 0.25]);
    owned.host.dispatch({ ...pointer, type: 'pointerdown', buttons: 1 });
    ui.frame();
    expect(Array.from(renderer.frame.commands.slice(6, 14))).toEqual([0.25, 0.75, 1, 0, 0, 2, 3, 0.5]);
    ui.destroy();
  });

  it('promotes bound transforms and resamples axis bindings through the retained paint cache', async () => {
    const owned = await services();
    const renderer = new RecordingRenderer({ version: 2 });
    const ui = createPortableUI({ ...owned, renderer, retainFrame: true });
    let x!: ReturnType<typeof useAnimatedValue>;
    let angle!: ReturnType<typeof useAnimatedValue>;
    function Panel() {
      x = useAnimatedValue(10);
      angle = useAnimatedValue(0);
      return (
        <View style={{ width: 20, height: 10, background: '#fff', translateX: x }}>
          <View style={{ width: 10, height: 5, background: '#000', rotate: angle, scaleY: angle.linear(1, 1) }} />
        </View>
      );
    }
    ui.render(<Panel />);
    await vi.waitFor(() => expect(angle).toBeDefined(), { interval: 5 });
    ui.frame(0);
    expect(renderer.frame.commands[0]).toBe(DrawOp.LayerOpen);
    expect(renderer.frame.commands[2]).toBe(10);
    x.snapTo(20);
    ui.frame(0);
    expect(renderer.frame.commands[0]).toBe(DrawOp.LayerReuse);
    expect(renderer.frame.commands[2]).toBe(20);
    angle.snapTo(0.5);
    ui.frame(0);
    const child = 2 * DRAW_COMMAND_STRIDE;
    expect(renderer.frame.commands[child]).toBe(DrawOp.LayerReuse);
    expect(renderer.frame.commands[child + 12]).toBe(1.5);
    expect(renderer.frame.commands[child + 13]).toBe(0.5);
    expect(ui.frame(0).drawCalls).toBe(0);
    ui.destroy();
  });

  it('retains transaction layers until settlement and rotates from the implicit neutral angle', async () => {
    const owned = await services();
    const renderer = new RecordingRenderer({ version: 2 });
    const ui = createPortableUI({ ...owned, renderer });
    let change!: (next: { translateX?: number; rotate?: number }) => void;
    function Panel() {
      const [style, set] = useState<{ translateX?: number; rotate?: number }>({});
      change = set;
      return <View style={{ width: 40, height: 20, background: '#fff', ...style }} />;
    }
    ui.render(<Panel />);
    await vi.waitFor(() => expect(change).toBeDefined(), { interval: 5 });
    ui.frame(0);
    const spec = { duration: 100, curve: 'linear' } as const;
    withAnimation(spec, () => change({ translateX: 40 }));
    ui.frame(10);
    expect(renderer.frame.commands[0]).toBe(DrawOp.LayerOpen);
    ui.frame(60);
    expect(renderer.frame.commands[0]).toBe(DrawOp.LayerReuse);
    expect(renderer.frame.commands[2]).toBe(20);
    ui.frame(110);
    expect(renderer.frame.commands[0]).toBe(DrawOp.Rect);
    withAnimation(spec, () => change({ translateX: 40, rotate: 1 }));
    ui.frame(120);
    expect(renderer.frame.commands[13]).toBe(0);
    ui.frame(170);
    expect(renderer.frame.commands[13]).toBe(0.5);
    ui.destroy();
  });

  it('promotes a timeline target and folds it back inline on cancellation', async () => {
    const owned = await services();
    const renderer = new RecordingRenderer({ version: 2 });
    const ui = createPortableUI({ ...owned, renderer });
    const target = createRef<NodeHandle>();
    ui.render(<View ref={target} style={{ width: 40, height: 20, background: '#fff' }} />);
    await vi.waitFor(() => expect(target.current).not.toBeNull(), { interval: 5 });
    ui.frame(0);
    expect(renderer.frame.commands[0]).toBe(DrawOp.Rect);
    const handle = createTimeline(animate(target, { scale: 2 }, { type: 'timing', duration: 100, curve: 'linear' }));
    handle.seek(20);
    ui.frame(10);
    expect(renderer.frame.commands[0]).toBe(DrawOp.LayerOpen);
    handle.seek(50);
    ui.frame(20);
    expect(renderer.frame.commands[0]).toBe(DrawOp.LayerReuse);
    expect(renderer.frame.commands[11]).toBe(1.5);
    handle.cancel();
    ui.frame(30);
    expect(renderer.frame.commands[0]).toBe(DrawOp.Rect);
    ui.destroy();
  });

  it('promotes an ordinary tween and reuses its rest geometry across translation and scale', async () => {
    const owned = await services();
    const renderer = new RecordingRenderer({ version: 2 });
    const ui = createPortableUI({ ...owned, renderer });
    const render = async (scale: number) => {
      ui.render(
        <View
          transition={{ type: 'timing', duration: 100, curve: 'linear' }}
          style={{ width: 40, height: 20, translateX: (scale - 1) * 20, scale, background: '#fff' }}
        />,
      );
      await settle();
    };
    await render(1);
    ui.frame(0);
    expect(renderer.frame.commands[0]).toBe(DrawOp.LayerOpen);
    await render(2);
    ui.frame(10);
    ui.frame(60);
    const mid = renderer.frame.commands;
    expect(mid[0]).toBe(DrawOp.LayerReuse);
    expect([...mid.slice(2, 8)]).toEqual([10, 0, 40, 20, 0.5, 0.5]);
    expect([...mid.slice(11, 13)]).toEqual([1.5, 1.5]);
    ui.destroy();
  });

  it('promotes a turned subtree at device scale and hits its inverse even on retained frames', async () => {
    const owned = await services();
    const host = createHeadlessHost({ width: 400, height: 300, scale: 2 });
    const renderer = new RecordingRenderer({ version: 2 });
    const ui = createPortableUI({ ...owned, renderer, host, retainFrame: true });
    const down = vi.fn<(event: UIPointerEvent) => void>();
    const paint = async (scaleX: number, opacity: number) => {
      ui.render(
        <View
          style={{
            width: 30,
            height: 20,
            translateX: 100,
            translateY: 10,
            anchorX: 0,
            anchorY: 0,
            scaleX,
            rotate: Math.PI / 2,
            opacity,
            overflow: 'hidden',
          }}
        >
          <View
            focusable
            label="Rotated"
            onPointerDown={down}
            style={{ width: 40, height: 10, opacity: 0.5, background: '#fff' }}
          />
        </View>,
      );
      await settle();
      ui.frame();
      return renderer.frame.commands;
    };
    const first = await paint(2, 0.5);
    expect([...first.slice(2, 13)]).toEqual([200, 20, 60, 40, 0, 0, 0.5, 0, 0, 2, 1]);
    expect(first[13]).toBeCloseTo(Math.PI / 2);
    const semantic = present(
      host.semantics.find((n) => n.label === 'Rotated'),
      'semantics match',
    );
    expect(semantic).toMatchObject({ opacity: 0.25, x: 90, y: 10, height: 80 });
    expect(semantic.width).toBeCloseTo(10);
    expect(ui.isPointerOverUI({ x: 94, y: 80 })).toBe(false);
    expect(ui.isPointerOverUI({ x: 94, y: 68 })).toBe(true);
    const moved = await paint(3, 0.25);
    expect(moved[0]).toBe(DrawOp.LayerReuse);
    expect(moved[8]).toBe(0.25);
    expect(moved[11]).toBe(3);
    expect(ui.frame().drawCalls).toBe(0);
    host.dispatch({
      ...key(''),
      type: 'pointerdown',
      x: 94,
      y: 73,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
    });
    expect(down.mock.calls[0]?.[0].localX).toBeCloseTo(21);
    expect(down.mock.calls[0]?.[0].localY).toBeCloseTo(6);
    ui.destroy();
  });

  it('promotes transition targets and falls back to anchored uniform scale without layers', async () => {
    for (const version of [1, 2] as const) {
      const owned = await services();
      const renderer = new RecordingRenderer({ version });
      const ui = createPortableUI({ ...owned, renderer });
      ui.render(
        <View
          transition={100}
          style={{ width: 20, height: 10, scaleX: 4, anchorX: 0, translateX: 30, background: '#fff' }}
        />,
      );
      await settle();
      ui.frame();
      const commands = renderer.frame.commands;
      if (version === 2) {
        expect(commands[0]).toBe(DrawOp.LayerOpen);
        expect(commands[11]).toBe(4);
      } else {
        expect([...commands.slice(0, 5)]).toEqual([DrawOp.Rect, 30, -5, 40, 20]);
      }
      ui.destroy();
    }
  });

  it('draws nested local content and reuses it as ancestors move, then folds back inline', async () => {
    const owned = await services();
    const { host } = owned;
    const renderer = new RecordingRenderer({ version: 2 });
    const ui = createPortableUI({ ...owned, renderer });
    async function paint(layer: boolean, x: number) {
      const mounted = createRef<NodeHandle>();
      ui.render(
        <View
          ref={mounted}
          layer={layer}
          style={{ width: 80, height: 40, translateX: x, translateY: 18, overflow: 'hidden' }}
        >
          <View layer={layer} style={{ width: 30, height: 22, translateX: 3, translateY: 5 }}>
            <View
              id="leaf"
              role="button"
              label="Nested"
              onPress={() => {}}
              style={{ width: 20, height: 10, translateX: 2, background: '#fff' }}
            />
          </View>
        </View>,
      );
      await vi.waitFor(() => expect(mounted.current).not.toBeNull(), { interval: 5 });
      ui.frame();
      expect(host.semantics.find((n) => n.id === 'leaf')).toMatchObject({
        x: x + 5,
        y: 23,
        width: 20,
        height: 10,
        clip: { x, y: 18, w: 80, h: 40 },
      });
      const ops = [];
      for (let i = 0; i < renderer.frame.commands.length; i += DRAW_COMMAND_STRIDE)
        ops.push([...renderer.frame.commands.slice(i, i + DRAW_COMMAND_STRIDE)]);
      return ops;
    }
    const first = await paint(true, 17);
    expect(first.filter((op) => op[0] === DrawOp.LayerOpen).map((op) => op.slice(2, 6))).toEqual([
      [17, 18, 80, 40],
      [3, 5, 30, 22],
    ]);
    expect(first.find((op) => op[0] === DrawOp.Rect)?.slice(1, 5)).toEqual([2, 0, 20, 10]);
    const moved = await paint(true, 30);
    expect(moved.map((op) => op[0])).toEqual([DrawOp.LayerReuse]);
    expect(moved[0]?.[2]).toBe(30);
    const inline = await paint(false, 30);
    expect(inline.find((op) => op[0] === DrawOp.Rect)?.slice(1, 5)).toEqual([35, 23, 20, 10]);
    expect(inline.some((op) => op[0] === DrawOp.LayerOpen || op[0] === DrawOp.LayerReuse)).toBe(false);
    ui.destroy();
  });

  it('positions a pointer-following glow in a translated layer', async ({ onTestFinished }) => {
    const owned = await services();
    const renderer = new RecordingRenderer({ version: 2 });
    const innerGlow = vi.fn();
    Object.assign(renderer, { innerGlow });
    const ui = createPortableUI({ ...owned, renderer });
    onTestFinished(() => ui.destroy());
    ui.render(
      <View
        layer
        style={{
          width: 80,
          height: 50,
          translateX: 25,
          translateY: 12,
          background: '#fff',
          innerGlow: { followPointer: true, color: '#000', sigma: 5 },
        }}
      />,
    );
    await settle();
    ui.frame(0);
    owned.host.dispatch({
      ...key(''),
      type: 'pointermove',
      pointerType: 'mouse',
      pointerId: 1,
      buttons: 0,
      button: -1,
      x: 32,
      y: 24,
    });
    ui.frame(1);
    expect(present(innerGlow.mock.lastCall, 'lastCall')[6]).toEqual([7, 12, 5, 0]);
  });

  it('uses the presented transform for hit testing, pointer and wheel coordinates and ancestor clips', async () => {
    const owned = await services();
    const { host } = owned;
    const renderer = new RecordingRenderer({ version: 2 });
    const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
    Object.assign(host, { presentedTransforms: () => transforms });
    const ui = createPortableUI({ ...owned, renderer, retainFrame: true });
    const down = vi.fn(),
      wheel = vi.fn();
    ui.render(
      <View layer style={{ width: 20, height: 20, translateX: 10, translateY: 10, overflow: 'hidden' }}>
        <View
          layer
          tooltip="Details"
          label="Moving"
          focusable
          onPointerDown={down}
          onWheel={wheel}
          style={{ width: 30, height: 20, translateX: 5, translateY: 5, background: '#fff' }}
        />
      </View>,
    );
    await settle();
    ui.frame();
    const ids = [];
    for (let i = 0; i < renderer.frame.commands.length; i += DRAW_COMMAND_STRIDE)
      if (renderer.frame.commands[i] === DrawOp.LayerOpen) ids.push(nth(renderer.frame.commands, i + 1));
    expect(ids).toHaveLength(2);
    transforms[nth(ids, 0)] = [0, 2, -2, 0, 100, 10];
    transforms[nth(ids, 1)] = [0, 2, -2, 0, 90, 20];
    const scroll = (x: number, y: number) =>
      host.dispatch({ ...key(''), type: 'wheel', x, y, deltaX: 0, deltaY: 1, deltaZ: 0, deltaMode: 0 });
    expect(ui.frame().drawCalls).toBe(0);
    expect(host.semantics.find((n) => n.label === 'Moving')).toMatchObject({
      x: 50,
      y: 20,
      width: 40,
      height: 60,
      clip: { x: 60, y: 10, w: 40, h: 40 },
      hidden: false,
    });
    expect(ui.isPointerOverUI({ x: 84, y: 28 })).toBe(true);
    expect(ui.isPointerOverUI({ x: 84, y: 60 })).toBe(false);
    host.dispatch({
      ...key(''),
      type: 'pointermove',
      x: 84,
      y: 28,
      pointerId: 1,
      pointerType: 'mouse',
      button: -1,
      buttons: 0,
    });
    expect(ui.tooltips.getSnapshot()).toEqual({ text: 'Details', x: 50, y: 20, width: 40, height: 60 });
    scroll(18, 18);
    scroll(84, 60);
    expect(wheel).not.toHaveBeenCalled();
    scroll(84, 28);
    host.dispatch({
      ...key(''),
      type: 'pointerdown',
      x: 84,
      y: 28,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
    });
    for (const callback of [down, wheel])
      expect(callback).toHaveBeenCalledWith(expect.objectContaining({ localX: 4, localY: 3 }));
    delete transforms[nth(ids, 0)];
    ui.frame();
    expect(host.semantics.find((n) => n.label === 'Moving')?.hidden).toBe(true);
    scroll(84, 28);
    transforms[nth(ids, 0)] = [1, 0, 1, 0, 0, 0];
    scroll(84, 28);
    expect(wheel).toHaveBeenCalledTimes(1);
    ui.destroy();
  });

  it.each(['pointercancel', 'pointermove', 'pointerup', 'frame'] as const)(
    'delivers one cancellation on %s after a captured transform vanishes',
    async (type) => {
      const owned = await services();
      const { host } = owned;
      const renderer = new RecordingRenderer({ version: 2 });
      const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
      Object.assign(host, { presentedTransforms: () => transforms });
      const ui = createPortableUI({ ...owned, renderer, retainFrame: true });
      const cancel = vi.fn(),
        hover = vi.fn(),
        down = vi.fn(),
        up = vi.fn();
      ui.render(
        <View
          layer
          style={{ width: 80, height: 80, overflow: 'scroll' }}
          onPointerDown={down}
          onPointerUp={up}
          onHover={hover}
          onPointerCancel={cancel}
        >
          <View style={{ height: 200, flexShrink: 0 }} />
        </View>,
      );
      await settle();
      ui.frame();
      const id = nth(renderer.frame.commands, 1);
      transforms[id] = [0, 2, -2, 0, 200, 10];
      const pointer = { ...key(''), x: 100, y: 30, pointerId: 1, pointerType: 'touch', button: 0, buttons: 1 };
      host.dispatch({ ...pointer, type: 'pointerdown' });
      expect(down).toHaveBeenCalledWith(expect.objectContaining({ scaleX: 2, localX: 10, localY: 50 }));
      host.dispatch({ ...pointer, type: 'pointermove', x: 102 });
      if (type === 'pointercancel') delete transforms[id];
      else transforms[id] = [0, 0, 0, 0, 0, 0];
      if (type === 'frame') ui.frame();
      else host.dispatch({ ...pointer, type, x: 160 });
      expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ scaleX: 2, localX: 10, localY: 49 }));
      expect(host.hasPointerCapture(1)).toBe(false);
      host.dispatch({ ...pointer, type: 'pointercancel' });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(up).not.toHaveBeenCalled();
      transforms[id] = [0, 2, -2, 0, 200, 10];
      ui.frame();
      expect(hover.mock.calls).toEqual([[true], [false]]);
      ui.destroy();
    },
  );

  it('preserves captured inline coordinates when a new layer cannot be presented', async () => {
    const owned = await services();
    const { host } = owned;
    const renderer = new RecordingRenderer({ version: 2 });
    Object.assign(host, { presentedTransforms: () => ({}) });
    const ui = createPortableUI({ ...owned, renderer });
    const cancel = vi.fn();
    const control = (layer: boolean) => (
      <View
        layer={layer}
        onPointerDown={() => {}}
        onPointerCancel={cancel}
        style={{ width: 80, height: 80, translateX: 9 }}
      />
    );
    ui.render(control(false));
    await settle();
    ui.frame();
    host.dispatch({
      ...key(''),
      x: 14,
      y: 20,
      type: 'pointerdown',
      pointerId: 2,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
    });
    expect(host.hasPointerCapture(2)).toBe(true);
    ui.render(control(true));
    await settle();
    ui.frame();
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ localX: 5, localY: 20 }));
    expect(host.hasPointerCapture(2)).toBe(false);
    ui.destroy();
  });

  it('restores the opener when a retained modal layer leaves presentation', async () => {
    const owned = await services();
    const { host } = owned;
    const renderer = new RecordingRenderer({ version: 2 });
    const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
    Object.assign(host, { presentedTransforms: () => transforms });
    const ui = createPortableUI({ ...owned, renderer, retainFrame: true, reducedMotion: true });
    ui.render(
      <View>
        <View id="opener" focusable label="Open" style={{ width: 40, height: 30 }} />
        <View layer modal role="dialog" label="Dialog" style={{ width: 100, height: 80 }}>
          <View id="inside" focusable label="Close" style={{ width: 40, height: 30 }} />
        </View>
      </View>,
    );
    await settle();
    ui.frame();
    const id = nth(renderer.frame.commands, 1);
    const focused = () => host.semantics.find((n) => n.key === host.focused)?.id;
    expect(ui.focus('opener')).toBe(true);
    transforms[id] = [1, 0, 0, 1, 10, 12];
    ui.frame();
    expect(focused()).toBe('inside');
    ui.frame();
    delete transforms[id];
    expect(ui.frame().drawCalls).toBe(0);
    expect(focused()).toBe('opener');
    ui.destroy();
  });

  it('navigates both ways by the presented centers of retained controls', async () => {
    const owned = await services();
    const { host } = owned;
    const renderer = new RecordingRenderer({ version: 2 });
    const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
    Object.assign(host, { presentedTransforms: () => transforms });
    const ui = createPortableUI({ ...owned, renderer, retainFrame: true, reducedMotion: true });
    ui.render(
      <View style={{ flexDirection: 'row' }}>
        <View layer focusable label="A" id="a" style={{ width: 100, height: 40 }} />
        <View layer focusable label="B" id="b" style={{ width: 100, height: 40 }} />
      </View>,
    );
    await settle();
    ui.frame();
    const a = present(
        host.semantics.find((n) => n.id === 'a'),
        'semantics match',
      ).key,
      b = present(
        host.semantics.find((n) => n.id === 'b'),
        'semantics match',
      ).key;
    transforms[a] = [1, 0, 0, 1, 100, 0];
    transforms[b] = [1, 0, 0, 1, 0, 0];
    expect(ui.frame().drawCalls).toBe(0);
    expect(ui.focus('b')).toBe(true);
    expect(ui.navigate('right')).toBe(true);
    expect(host.focused).toBe(a);
    expect(ui.navigate('left')).toBe(true);
    expect(host.focused).toBe(b);
    ui.destroy();
  });

  it('reveals a focused control at its presented offset inside an inline scroller', async () => {
    const owned = await services();
    const { host } = owned;
    const renderer = new RecordingRenderer({ version: 2 });
    const scroll = createScrollHandle();
    const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
    Object.assign(host, { presentedTransforms: () => transforms });
    const ui = createPortableUI({ ...owned, renderer });
    ui.render(
      <View scrollHandle={scroll} style={{ width: 200, height: 100, overflow: 'scroll' }}>
        <View layer focusable id="moving" label="Moving" style={{ width: 80, height: 20, flexShrink: 0 }} />
        <View style={{ height: 400, flexShrink: 0 }} />
      </View>,
    );
    await settle();
    ui.frame();
    const id = present(
      host.semantics.find((n) => n.id === 'moving'),
      'semantics match',
    ).key;
    transforms[id] = [1, 0, 0, 1, 0, 180];
    ui.frame();
    expect(ui.focus('moving')).toBe(true);
    ui.frame();
    expect(scroll.getSnapshot().offset).toBe(100);
    ui.destroy();
  });

  it('keeps explicit layers inline for original draw hosts', async () => {
    const { ui, renderer } = await fixture();
    ui.render(<View layer style={{ width: 20, height: 12, translateX: 32, background: '#fff' }} />);
    await settle();
    ui.frame();
    expect([...renderer.frame.commands.slice(0, 5)]).toEqual([DrawOp.Rect, 32, 0, 20, 12]);
    ui.destroy();
  });
});

it('tracks captured touch deltas in the rotated scroll axis of the presented layer', async () => {
  const owned = await services();
  const { host } = owned;
  const renderer = new RecordingRenderer({ version: 2 });
  const scroll = createScrollHandle();
  const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
  Object.assign(host, { presentedTransforms: () => transforms });
  const ui = createPortableUI({ ...owned, renderer });
  ui.render(
    <View layer scrollHandle={scroll} style={{ width: 80, height: 80, overflow: 'scroll' }}>
      <View style={{ height: 400, flexShrink: 0 }} />
    </View>,
  );
  await settle();
  ui.frame(0);
  transforms[nth(renderer.frame.commands, 1)] = [0, 2, -2, 0, 200, 10];
  const pointer = { ...key(''), x: 100, y: 30, pointerId: 1, pointerType: 'touch', button: 0, buttons: 1 };
  host.dispatch({ ...pointer, type: 'pointerdown' });
  host.dispatch({ ...pointer, type: 'pointermove', x: 160 });
  host.dispatch({ ...pointer, type: 'pointerup', x: 160, buttons: 0 });
  ui.frame(16);
  expect(scroll.getSnapshot().offset).toBe(30);
  ui.destroy();
});

it('places an editor in surface units even on a high-density retained layer', async () => {
  const owned = await services();
  const { host } = owned;
  host.resize(300, 200, 2);
  const renderer = new RecordingRenderer({ version: 2 });
  const ui = createPortableUI({ ...owned, renderer });
  ui.render(
    <View layer style={{ width: 150, height: 80, translateX: 24, translateY: 17 }}>
      <TextInput label="Edit" id="field" value="abc" onValueChange={() => {}} style={{ width: 110, height: 30 }} />
    </View>,
  );
  await settle();
  ui.frame();
  expect([...renderer.frame.commands.slice(2, 6)]).toEqual([48, 34, 300, 160]);
  expect(host.semantics.find((n) => n.id === 'field')).toMatchObject({ x: 24, y: 17, width: 110, height: 30 });
  ui.destroy();
});

describe('clipped paint', () => {
  it('keeps decorations touching a fractional scissor edge', async () => {
    const { ui, renderer } = await fixture();
    ui.render(
      <View style={{ width: 100, height: 100, translateX: 10.75, overflow: 'hidden' }}>
        <View style={{ width: 10, height: 20, translateX: -10, background: '#fff' }} />
      </View>,
    );
    await settle();
    ui.frame(0);
    const { commands } = renderer.frame;
    expect(commands[DRAW_COMMAND_STRIDE]).toBe(DrawOp.Rect);
    expect(commands[DRAW_COMMAND_STRIDE + 1]).toBe(0.75);
    ui.destroy();
  });
  it('bounds draw volume by the viewport rather than the number of mounted rows', async () => {
    const { ui, renderer, host } = await fixture();
    const scrollHandle = createScrollHandle();
    ui.render(
      <ScrollArea scrollHandle={scrollHandle} label="Rows" style={{ width: 200, height: 100 }}>
        {Array.from({ length: 100 }, (_, i) => (
          <View key={i} style={{ height: 20, flexShrink: 0, background: '#fff' }}>
            <Text style={{ fontSize: 12 }}>Row</Text>
          </View>
        ))}
      </ScrollArea>,
    );
    await vi.waitFor(() => {
      ui.frame(0);
      expect(scrollHandle.getSnapshot()).toMatchObject({ connected: true, viewportHeight: 100 });
    });
    expect(renderer.submittedQuads).toBeGreaterThanOrEqual(20);
    expect(renderer.submittedQuads).toBeLessThan(30);
    host.dispatch({ ...key(''), type: 'wheel', x: 30, y: 30, deltaX: 0, deltaY: 710, deltaZ: 0, deltaMode: 0 });
    ui.frame(16);
    expect(renderer.submittedQuads).toBeGreaterThanOrEqual(20);
    expect(renderer.submittedQuads).toBeLessThan(30);
    ui.destroy();
  });

  it('scales vertical glow displacement independently of layout and culls the displaced bounds', async ({
    onTestFinished,
  }) => {
    const { ui, host, renderer } = await fixture();
    onTestFinished(() => ui.destroy());
    host.resize(200, 100, 2);
    const glow = (offsetY: number) => ({ color: '#fff', spread: 2, offsetY });
    ui.render(
      <View style={{ width: 100, height: 100, overflow: 'hidden' }}>
        <View
          style={{
            position: 'absolute',
            top: 150,
            width: 20,
            height: 20,
            scale: 2,
            glow: glow(-40),
            background: '#fff',
          }}
        />
        <View style={{ position: 'absolute', top: 15, width: 20, height: 20, glow: glow(100), background: '#fff' }} />
        <View style={{ position: 'absolute', top: -50, width: 20, height: 20, glow: glow(60) }} />
      </View>,
    );
    await settle();
    ui.frame(0);
    const centers: number[] = [];
    const boxes: number[] = [];
    const { commands } = renderer.frame;
    for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE) {
      if (commands[at] === DrawOp.Glow) centers.push(nth(commands, at + 2));
      if (commands[at] === DrawOp.Rect) boxes.push(nth(commands, at + 2));
    }
    expect(centers).toEqual([160, 40]);
    expect(boxes).toEqual([30]);
  });
  it('keeps overflowing children and glows but omits fully clipped paint', async () => {
    const { ui, renderer } = await fixture();
    ui.render(
      <View style={{ width: 100, height: 100, overflow: 'hidden' }}>
        <View style={{ position: 'absolute', top: 150, width: 20, height: 20, background: '#fff' }}>
          <View style={{ position: 'absolute', top: -100, width: 10, height: 10, background: '#fff' }} />
        </View>
        <View style={{ position: 'absolute', top: 150, width: 20, height: 20, overflow: 'hidden' }}>
          <View style={{ position: 'absolute', top: -100, width: 10, height: 10, background: '#fff' }} />
        </View>
        <View style={{ position: 'absolute', top: 110, width: 20, height: 20, glow: { color: '#fff', spread: 24 } }} />
      </View>,
    );
    await settle();
    ui.frame(0);
    const ops = renderer.frame.commands.filter((_, i) => i % DRAW_COMMAND_STRIDE === 0);
    expect([...ops].filter((op) => op === DrawOp.Rect)).toHaveLength(1);
    expect([...ops]).toContain(DrawOp.Glow);
    ui.destroy();
  });
});
it('times command-only retries and reports replayed nodes without enabling a public profile', async ({
  onTestFinished,
}) => {
  const owned = await services();
  const clock = new ManualClock();
  owned.host.scheduler.now = () => clock.now();
  const frames: import('../src/core.ts').FrameMetrics[] = [];
  const ui = createPortableUI({ ...owned, observer: { frame: (metrics) => frames.push(metrics) } });
  onTestFinished(() => ui.destroy());
  const handle = createScrollHandle();
  ui.render(
    <ScrollArea scrollHandle={handle} label="Rows" style={{ height: 80 }}>
      <View style={{ height: 500, flexShrink: 0, background: '#ffee00' }} />
    </ScrollArea>,
  );
  await settle();
  ui.frame();
  const unsubscribe = handle.subscribe(() => {
    clock.advance(3);
    if (handle.getSnapshot().offset === 10) handle.scrollTo(40);
  });
  handle.scrollTo(10);
  expect(ui.frame().profile).toBeUndefined();
  unsubscribe();
  ui.frame();
  expect(frames).toHaveLength(3);
  expect(frames[1]).toMatchObject({ scrollCommitMs: 6, layoutPasses: 0, regions: [{ offset: 40 }] });
  expect(nth(frames, 2).walkedNodes).toBeLessThan(nth(frames, 2).paintedNodes);
  expect(nth(frames, 2).scrollCommitMs).toBe(0);
});

it('reports per-root frame regions independently of public profiles and isolates observer failures', async () => {
  const owned = await services();
  const frames: import('../src/core.ts').FrameMetrics[] = [];
  const onError = vi.fn();
  const ui = createPortableUI({
    ...owned,
    onError,
    observer: {
      react: true,
      frame(metrics) {
        frames.push(metrics);
        if (metrics.update === 1) throw new Error('observer failed');
      },
    },
  });
  const handle = createScrollHandle();
  ui.render(
    <ScrollArea scrollHandle={handle} label="items" style={{ height: 120 }}>
      <View style={{ height: 900, flexShrink: 0 }} />
    </ScrollArea>,
  );
  await settle();
  expect(ui.frame().profile).toBeUndefined();
  expect(onError).toHaveBeenCalledOnce();
  handle.scrollTo(25);
  ui.frame();
  expect(frames.map((frame) => frame.update)).toEqual([1, 2]);
  expect(nth(frames, 0).regions[0]?.offset).toBe(0);
  expect(nth(frames, 1).regions[0]).toMatchObject({ label: 'items', offset: 25, id: nth(frames, 0).regions[0]?.id });
  expect(nth(frames, 1).regions[0]?.handle).toBe(handle);
  expect(nth(frames, 1).painterMs).toBeGreaterThanOrEqual(0);
  expect(nth(frames, 1).batchEndMs).toBeGreaterThanOrEqual(0);
  expect(nth(frames, 1).afterPaintMs).toBeGreaterThanOrEqual(0);
  expect(Array.isArray(ui.inspectReactCaches())).toBe(true);
  ui.destroy();
  expect(frames).toHaveLength(2);
});

it('reports the painted offset before automatic focus reveals the next frame', async () => {
  const owned = await services();
  const offsets: number[] = [];
  const ui = createPortableUI({
    ...owned,
    observer: {
      frame: ({ regions }) =>
        offsets.push(
          present(
            regions.find((r) => r.label === 'items'),
            'regions match',
          ).offset,
        ),
    },
  });
  ui.render(
    <Dialog label="Dialog" open onOpenChange={() => {}}>
      <ScrollArea label="items" style={{ height: 120 }}>
        <View style={{ height: 500, flexShrink: 0 }} />
        <Button style={{ height: 40, flexShrink: 0 }} label="Last" onPress={() => {}} />
      </ScrollArea>
    </Dialog>,
  );
  await settle();
  ui.frame(0);
  ui.frame(16);
  expect(offsets[0]).toBe(0);
  expect(offsets[1]).toBe(420);
  ui.destroy();
});

it('does not notify an observer after focus destroys the root', async () => {
  const owned = await services();
  const frame = vi.fn();
  const ui = createPortableUI({ ...owned, observer: { frame } });
  const focus = vi.fn(() => ui.destroy());
  ui.render(
    <Dialog label="Dialog" open onOpenChange={() => {}}>
      <Button label="Close" onFocus={focus} onPress={() => {}} />
    </Dialog>,
  );
  await settle();
  ui.frame(0);
  expect(focus).toHaveBeenCalledOnce();
  expect(frame).not.toHaveBeenCalled();
});

describe('portable UI contract', () => {
  it.each([
    [240, undefined, 240],
    [440, undefined, 400],
    [-45, undefined, 0],
    [440, 650, 650],
  ] as const)(
    'carries host motion into logical windows from raw offset %s with pending offset %s',
    async (raw, pending, expected) => {
      const { NativeScrollPresentation } = await import('../src/platform/native-scroll.ts');
      let offset = 20;
      const presentation = new NativeScrollPresentation(
        () => {},
        () => offset,
        () => {},
      );
      const ui = createPortableUI({ ...(await services()), presentation });
      const handle = createScrollHandle();
      const list = (logical: boolean) => (
        <ScrollArea
          label="List"
          scrollHandle={handle}
          style={{ height: 100, width: 200 }}
          scrollContent={logical ? { height: 1000, origin: 0 } : undefined}
        >
          <View style={{ height: 500, flexShrink: 0 }} />
        </ScrollArea>
      );
      await renderCommitted(ui, list(false));
      ui.frame();
      ui.frame();
      expect(handle.getSnapshot()).toMatchObject({ offset: 20, mode: 'native' });
      offset = raw;
      await renderCommitted(ui, list(true));
      if (pending !== undefined) handle.scrollTo(pending);
      ui.frame();
      expect(handle.getSnapshot()).toMatchObject({ offset: expected, mode: 'canvas' });
      ui.destroy();
    },
  );

  it('keeps the final logical row pixel-aligned beyond layout precision', async () => {
    const { ui, host } = await fixture();
    const handle = createScrollHandle();
    const height = 880_000_006,
      origin = 839 * 2 ** 20;
    ui.render(
      <ScrollArea
        label="Window"
        scrollHandle={handle}
        scrollContent={{ height, origin }}
        style={{ width: 100, height: 100 }}
      >
        <Button
          id="last"
          label="Last"
          style={{ position: 'absolute', top: height - origin - 22, width: 100, height: 22 }}
          onPress={() => {}}
        />
      </ScrollArea>,
    );
    await settle();
    handle.scrollTo(height);
    ui.frame(0);
    expect(handle.getSnapshot()).toMatchObject({ contentHeight: height, offset: height - 100, mode: 'canvas' });
    expect(host.semantics.find((n) => n.id === 'last')).toMatchObject({ y: 78, height: 22 });
    ui.destroy();
  });

  it('initializes a scroll region once from its viewport unless a command was queued', async () => {
    const { ui } = await fixture();
    const a = createScrollHandle(),
      b = createScrollHandle();
    const initial = vi.fn((height: number) => 500 - height);
    b.scrollTo(12);
    const scene = (height: number) => (
      <View>
        {[a, b].map((handle, i) => (
          <ScrollArea label={String(i)} key={i} scrollHandle={handle} initialScrollOffset={initial} style={{ height }}>
            <View style={{ height: 500, flexShrink: 0 }} />
          </ScrollArea>
        ))}
      </View>
    );
    ui.render(scene(100));
    await settle();
    ui.frame(0);
    expect(a.getSnapshot().offset).toBe(400);
    expect(b.getSnapshot().offset).toBe(12);
    a.scrollTo(50);
    ui.render(scene(110));
    await settle();
    ui.frame(16);
    expect(initial.mock.calls).toEqual([[100]]);
    expect(a.getSnapshot().offset).toBe(50);
    ui.destroy();
  });

  it('uses the pending target when revealing adjacent virtual rows before a frame', async () => {
    const { ui } = await fixture();
    const handle = createVirtualListHandle();
    ui.render(
      <VirtualList
        label="Rows"
        handle={handle}
        items={Array.from({ length: 100 }, (_, i) => i)}
        itemHeight={20}
        getItemKey={(i: number) => i}
        getItemLabel={String}
        renderItem={(i) => <Text>{String(i)}</Text>}
        style={{ height: 100 }}
      />,
    );
    // A timer tick need not flush the concurrent mount. Observe the initial
    // viewport before issuing both commands, without a frame between them.
    await vi.waitFor(() => {
      ui.frame(0);
      expect(handle.scroll.getSnapshot()).toMatchObject({ connected: true, viewportHeight: 100 });
    });
    expect(handle.scrollToIndex(40, 'start')).toBe(true);
    expect(handle.scrollToIndex(41)).toBe(true);
    expect(handle.scroll.getSnapshot().offset).toBe(0);
    ui.frame(16);
    expect(handle.scroll.getSnapshot().offset).toBe(800);
    ui.destroy();
  });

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
      const at = present(
        Array.from({ length: commands.length / DRAW_COMMAND_STRIDE }, (_, i) => i * DRAW_COMMAND_STRIDE).find(
          (index) => commands[index] === DrawOp.Image,
        ),
        'from match',
      );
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

  it('returns focus from a dialog to the pressed control only if that had focus before', async () => {
    const { ui, host } = await fixture();
    function Scene() {
      const [open, setOpen] = useState(false);
      return (
        <View>
          <Button id="open" label="Open" style={{ width: 80, height: 40 }} onPress={() => setOpen(true)} />
          <Dialog label="Dialog" open={open} onOpenChange={setOpen}>
            <Button id="close" label="Close" onPress={() => {}} />
          </Dialog>
        </View>
      );
    }
    ui.render(<Scene />);
    await settle();
    ui.frame(0);
    const pointer = { ...key(''), x: 20, y: 20, pointerId: 1, pointerType: 'mouse', button: 0 } as const;
    const control = (id: string) => host.semantics.find((n) => n.id === id)?.key;
    for (const focused of [false, true]) {
      if (focused) ui.focus('open');
      expect(host.focused === control('open')).toBe(focused);
      host.dispatch({ ...pointer, type: 'pointerdown', buttons: 1 });
      host.dispatch({ ...pointer, type: 'pointerup', buttons: 0 });
      await settle();
      ui.frame(16);
      expect(host.focused).toBe(control('close'));
      host.dispatch(key('Escape'));
      await settle();
      ui.frame(32);
      expect(host.focused).toBe(focused ? control('open') : undefined);
    }
    ui.destroy();
  });

  it.each(['a hotkey', 'a cancelled press', 'a press that left the control'])(
    'does not return focus to an earlier pressed control after %s',
    async (kind) => {
      const { ui, host } = await fixture();
      let show = () => {};
      function Scene() {
        const [open, setOpen] = useState(false);
        show = () => setOpen(true);
        return (
          <View>
            <Button id="plain" label="Plain" style={{ width: 80, height: 40 }} onPress={() => {}} />
            <Button label="Open" hotkey="o" style={{ width: 80, height: 40 }} onPress={show} />
            <Dialog label="Dialog" open={open} onOpenChange={setOpen}>
              <Button id="close" label="Close" onPress={() => {}} />
            </Dialog>
          </View>
        );
      }
      ui.render(<Scene />);
      await settle();
      ui.frame(0);
      const control = (id: string) => host.semantics.find((n) => n.id === id)?.key;
      const pointer = { ...key(''), x: 20, y: 20, pointerId: 1, pointerType: 'mouse', button: 0 } as const;
      ui.focus('plain');
      host.dispatch({ ...pointer, type: 'pointerdown', buttons: 1 });
      if (kind === 'a cancelled press') host.dispatch({ ...pointer, type: 'pointercancel', buttons: 0 });
      else host.dispatch({ ...pointer, type: 'pointerup', buttons: 0, ...(kind === 'a hotkey' ? {} : { y: 300 }) });
      if (kind === 'a hotkey') host.dispatch(key('o'));
      else show();
      await settle();
      ui.frame(16);
      expect(host.focused).toBe(control('close'));
      host.dispatch(key('Escape'));
      await settle();
      ui.frame(32);
      expect(host.focused).toBeUndefined();
      ui.destroy();
    },
  );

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
      id = present(
        host.semantics.find((n) => n.id === 'editor'),
        'semantics match',
      ).key;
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

it('binds animation to transforms and opacity without rendering React per frame', async () => {
  const { ui, renderer, host } = await fixture();
  let now = 0;
  vi.spyOn(host.scheduler, 'now').mockImplementation(() => now);
  let position!: import('../src/motion/index.ts').AnimatedValue;
  let renders = 0;
  function Row() {
    renders++;
    position = useAnimatedValue(0);
    return (
      <View
        transition={500}
        style={{ width: 20, height: 20, background: '#fff', translateX: position, opacity: position.linear(-0.005, 1) }}
      />
    );
  }
  ui.render(
    <StrictMode>
      <Row />
    </StrictMode>,
  );
  await settle();
  ui.frame(0);
  const count = renders;
  const done = position.animateTo(100, { type: 'timing', duration: 100, curve: 'linear' });
  ui.frame((now = 50));
  expect(renderer.frame.commands[1]).toBeCloseTo(50);
  expect(renderer.frame.commands[8]).toBeCloseTo(0.75);
  ui.frame((now = 100));
  await done;
  expect(renderer.frame.commands[1]).toBe(100);
  expect(renders).toBe(count);
  position.snapTo(10);
  ui.frame((now = 120));
  expect(renderer.frame.commands[1]).toBe(10);
  ui.destroy();
  expect(() => position.snapTo(5)).toThrow(/destroyed/);
});

it('settles an active binding on the next frame when motion scale becomes zero', async ({ onTestFinished }) => {
  const { ui, renderer, host } = await fixture();
  onTestFinished(() => ui.destroy());
  vi.spyOn(host.scheduler, 'now').mockReturnValue(0);
  let offset!: ReturnType<typeof useAnimatedValue>;
  function Row() {
    offset = useAnimatedValue(0);
    return <View style={{ width: 20, height: 20, background: '#fff', translateX: offset }} />;
  }
  ui.render(<Row />);
  await settle();
  ui.frame(0);
  const done = offset.animateTo(100, { type: 'timing', duration: 1000, curve: 'linear', reducedMotion: 'keep' });
  ui.frame(250);
  expect(renderer.frame.commands[1]).toBeCloseTo(25);
  ui.setMotion({ ...defaultPlatformMotion, animationScale: 0 });
  ui.frame(251);
  expect(renderer.frame.commands[1]).toBe(100);
  await expect(done).resolves.toEqual({ value: 100, velocity: 0 });
  ui.setMotion(defaultPlatformMotion);
  ui.frame(300);
  expect(offset.value).toBe(100);
});

it('takes the last bound sample as the starting point for a later transaction', async () => {
  const { ui, renderer } = await fixture();
  let bind!: (enabled: boolean) => void;
  let offset!: ReturnType<typeof useAnimatedValue>;
  function Item() {
    const [bound, set] = useState(false);
    bind = set;
    offset = useAnimatedValue(20);
    return <View style={{ width: 20, height: 20, background: '#fff', translateX: bound ? offset : 100 }} />;
  }
  ui.render(<Item />);
  await vi.waitFor(() => expect(bind).toBeDefined(), { interval: 5 });
  ui.frame(0);
  withAnimation(500, () => bind(true));
  ui.frame(10);
  expect(renderer.frame.commands[1]).toBe(20);
  offset.snapTo(40);
  ui.frame(20);
  expect(renderer.frame.commands[1]).toBe(40);
  withAnimation({ duration: 100, curve: 'linear' }, () => bind(false));
  ui.frame(30);
  expect(renderer.frame.commands[1]).toBe(40);
  ui.frame(80);
  expect(renderer.frame.commands[1]).toBeCloseTo(70);
  ui.frame(130);
  expect(renderer.frame.commands[1]).toBe(100);
  ui.destroy();
});

it.each([0, 2])('uses platform timing and motion scale %i for a bound value', async (animationScale) => {
  const owned = await services();
  const ui = createPortableUI({
    ...owned,
    motion: { duration: 100, curve: [0, 0, 1, 1], reducedMotion: false, animationScale },
  });
  vi.spyOn(owned.host.scheduler, 'now').mockReturnValue(0);
  let value!: ReturnType<typeof useAnimatedValue>;
  function Item() {
    value = useAnimatedValue(0);
    return (
      <View transition={{ translateX: 200 }} style={{ width: 10, height: 10, background: '#fff', translateX: value }} />
    );
  }
  ui.render(<Item />);
  await settle();
  ui.frame(0);
  const done = value.animateTo(100, { type: 'timing', duration: 'platform', curve: 'platform' });
  ui.frame(100);
  expect(owned.renderer.frame.commands[1]).toBeCloseTo(animationScale ? 50 : 100);
  ui.frame(200);
  await done;
  expect(owned.renderer.frame.commands[1]).toBe(100);
  ui.destroy();
});

it('interrupts animations on unmount and honors root-local motion preferences', async () => {
  const { ui, renderer } = await fixture();
  let value!: import('../src/motion/index.ts').AnimatedValue;
  function Item() {
    value = useAnimatedValue(2);
    return <View style={{ width: 20, height: 20, background: '#fff', translateX: value }} />;
  }
  ui.render(<Item />);
  await settle();
  ui.frame(0);
  ui.setReducedMotion(true);
  await value.animateTo(12, { type: 'timing', duration: 200, reducedMotion: 'instant' });
  ui.frame(1);
  expect(renderer.frame.commands[1]).toBe(12);
  ui.setReducedMotion(false);
  const aborted = expect(value.animateTo(90, { type: 'timing', duration: 200 })).rejects.toMatchObject({
    name: 'AnimationInterrupted',
  });
  ui.render(null);
  await settle();
  await aborted;
  ui.destroy();
});
async function batchFixture(scale = 1) {
  const { ui, host, renderer } = await fixture();
  host.resize(400, 300, scale);
  return {
    renderer,
    frame: () => ui.frame(),
    destroy: () => ui.destroy(),
    async render(element: React.ReactElement) {
      ui.render(element);
      await settle();
      ui.frame();
    },
  };
}
// The Rect records of the last frame: x, y, width, height and the color's red (in 255ths) and alpha.
function rects(ui: Awaited<ReturnType<typeof batchFixture>>) {
  const commands = ui.renderer.frame.commands;
  const found: number[][] = [];
  for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE) {
    if (commands[at] !== DrawOp.Rect) continue;
    found.push([
      nth(commands, at + 1),
      nth(commands, at + 2),
      nth(commands, at + 3),
      nth(commands, at + 4),
      Math.round(nth(commands, at + 5) * 255),
      nth(commands, at + 8),
    ]);
  }
  return found;
}

const columns = {
  // Inside; past the right edge; outside; above and left of the box; an unknown color; transparent.
  x: [5, 95, 120, -5, 10, 10],
  y: [5, 0, 0, 40, 10, 10],
  width: [10, 20, 10, 10, 5, 5],
  height: [10, 10, 10, 20, 5, 5],
  colorIndex: [0, 1, 0, 1, 5, 2],
};
const batch = (palette: string[], extra: object = {}) =>
  createElement(RectBatch, { style: { left: 10, top: 20, width: 100, height: 50 }, ...columns, palette, ...extra });

test('replay sees in-place changes to rectangle columns and palette without a render', async ({ onTestFinished }) => {
  const ui = await batchFixture();
  onTestFinished(ui.destroy);
  const x = new Float32Array([5]);
  const palette = ['#ff0000'];
  await ui.render(<View>{batch(palette, { x })}</View>);
  ui.frame();
  assert.deepEqual(rects(ui), [[15, 25, 10, 10, 255, 1]]);
  x[0] = 7;
  palette[0] = '#000000';
  ui.frame();
  assert.deepEqual(rects(ui), [[17, 25, 10, 10, 0, 1]]);
});

test('a fully clipped batch submits no rectangles to the renderer', async () => {
  const ui = await batchFixture();
  await ui.render(
    <View style={{ width: 120, height: 10, overflow: 'hidden' }}>{batch(['#ff0000', '#800000', 'transparent'])}</View>,
  );
  assert.deepEqual(rects(ui), []);
  ui.destroy();
});

test('a batch clips its rectangles to its box and skips those outside it', async () => {
  const ui = await batchFixture();
  await ui.render(batch(['#ff0000', '#800000', 'transparent']));
  assert.deepEqual(rects(ui), [
    [15, 25, 10, 10, 255, 1],
    [105, 20, 5, 10, 128, 1],
    [10, 60, 5, 10, 128, 1],
  ]);
  ui.destroy();
});

test('a new palette recolors the same columns', async () => {
  const ui = await batchFixture();
  await ui.render(batch(['#ff0000', '#800000', 'transparent']));
  await ui.render(batch(['#000000', '#ffffff', 'transparent']));
  assert.deepEqual(
    rects(ui).map((rect) => rect[4]),
    [0, 255, 255],
  );
  ui.destroy();
});

test('count limits the rectangles drawn, and a scaled device multiplies every edge', async () => {
  const ui = await batchFixture(2);
  await ui.render(batch(['#ff0000', '#800000', 'transparent'], { count: 1 }));
  assert.deepEqual(rects(ui), [[30, 50, 20, 20, 255, 1]]);
  ui.destroy();
});

test('rounded rectangles keep their shape at the edges, clipped to the box', async () => {
  const ui = await batchFixture();
  await ui.render(batch(['#ff0000', '#800000', 'transparent'], { radius: 4 }));
  const commands = ui.renderer.frame.commands;
  const clips: number[][] = [];
  for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE)
    if (commands[at] === DrawOp.Clip) clips.push([...commands.subarray(at + 1, at + 6)]);
  assert.deepEqual(rects(ui), [
    [15, 25, 10, 10, 255, 1],
    [105, 20, 20, 10, 128, 1],
    [5, 60, 10, 20, 128, 1],
  ]);
  assert.deepEqual(clips[0], [1, 10, 20, 100, 50]);
  ui.destroy();
});

test('the frame counts the quads a batch submits', async () => {
  const ui = await batchFixture();
  await ui.render(batch(['#ff0000', '#800000', 'transparent']));
  assert.equal(ui.renderer.submittedQuads, rects(ui).length);
  ui.destroy();
});

it('focus reveals an offscreen item through its attached host driver', async () => {
  const { NativeScrollPresentation } = await import('../src/platform/native-scroll.ts');
  const owned = await services();
  let offset = 0;
  const regions: (number | undefined)[] = [];
  const presentation = new NativeScrollPresentation(
    ([id]) => regions.push(id),
    () => offset,
    (_id, value) => {
      offset = value;
    },
  );
  const ui = createPortableUI({ ...owned, presentation });
  const handle = createScrollHandle();
  ui.render(
    <ScrollArea scrollHandle={handle} label="List" style={{ height: 100, width: 200 }}>
      <View style={{ height: 400, flexShrink: 0 }} />
      <Button id="last" label="Last" style={{ height: 30, flexShrink: 0 }} onPress={() => {}} />
    </ScrollArea>,
  );
  await settle();
  ui.frame();
  ui.frame();
  expect(handle.getSnapshot()).toMatchObject({ mode: 'native', region: regions.at(-1) });
  expect(ui.focus('last')).toBe(true);
  ui.frame();
  expect(offset).toBe(330);
  expect(handle.getSnapshot().offset).toBe(offset);
  ui.destroy();
});

it('reports caret geometry and routes preedit separately from key presses until unmount', async () => {
  const { ui, host } = await fixture();
  const seen: string[] = [];
  ui.render(
    <View
      focusable
      id="field"
      label="Field"
      style={{ width: 100, height: 36 }}
      textCaret={{ x: 4, y: 3, height: 12 }}
      onComposition={(event) => seen.push(event.text)}
      onKeyDown={(event) => {
        seen.push(event.key);
        event.preventDefault();
      }}
    />,
  );
  await settle();
  ui.frame(0);
  expect(ui.focus('field')).toBe(true);
  expect(host.textCaret).toEqual({ x: 4, y: 3, width: 1, height: 12 });
  const send = () => {
    host.dispatch({ type: 'composition', text: 'あ', start: 0, length: 1 });
    return host.dispatch({ type: 'keydown', key: 'Escape' });
  };
  expect(send()).toBe(true);
  ui.render(null);
  await settle();
  send();
  expect(seen).toEqual(['あ', 'Escape']);
  ui.frame(1);
  expect(host.textCaret).toBeUndefined();
  ui.destroy();
});

describe('live motion preferences', () => {
  it('preserves a host animation cutoff across preset and reduction overrides', () => {
    const preferences = new MotionPreferences();
    preferences.setHostMotion({ ...defaultPlatformMotion, animationScale: 0 });
    preferences.override = false;
    preferences.setMotion({ ...defaultPlatformMotion, animationScale: 2 });
    expect(preferences.reducedMotion).toBe(true);
    expect(preferences.motion?.animationScale).toBe(0);
    preferences.setHostMotion(defaultPlatformMotion);
    expect(preferences.reducedMotion).toBe(false);
    expect(preferences.motion?.animationScale).toBe(2);
  });

  it('wakes a retained frame on host changes, cuts off keep transitions and resumes from that value', async ({
    onTestFinished,
  }) => {
    const owned = await services();
    let notify!: (value: PlatformMotion) => void;
    const ui = createPortableUI({
      ...owned,
      retainFrame: true,
      motion: defaultPlatformMotion,
      host: {
        ...owned.host,
        subscribeMotion(listener) {
          notify = listener;
          return () => {};
        },
      },
    });
    onTestFinished(() => ui.destroy());
    const target = async (translateX: number) => {
      ui.render(
        <View
          transition={{ translateX: { duration: 100, reducedMotion: 'keep' } }}
          style={{ width: 20, height: 20, background: '#fff', translateX }}
        />,
      );
      await settle();
      ui.frame(1);
      return owned.renderer.frame.commands[1];
    };
    expect(await target(0)).toBe(0);
    expect(ui.frame(1).drawCalls).toBe(0);
    notify({ ...defaultPlatformMotion, reducedMotion: true });
    expect(ui.frame(1).drawCalls).toBeGreaterThan(0);
    expect(await target(50)).toBe(0);
    notify({ ...defaultPlatformMotion, animationScale: 0 });
    ui.frame(1);
    expect(owned.renderer.frame.commands[1]).toBe(50);
    notify(defaultPlatformMotion);
    expect(await target(100)).toBe(50);
    ui.frame(101);
    expect(owned.renderer.frame.commands[1]).toBe(100);
  });

  it('drops settled keep endpoints at zero scale even when reduced motion was already on', async ({
    onTestFinished,
  }) => {
    const owned = await services();
    const ui = createPortableUI({ ...owned, retainFrame: true, reducedMotion: true });
    onTestFinished(() => ui.destroy());
    const target = async (translateX: number) => {
      ui.render(
        <View
          transition={{ translateX: { duration: 100, repeat: 1, autoreverse: true, reducedMotion: 'keep' } }}
          style={{ width: 20, height: 20, background: '#fff', translateX }}
        />,
      );
      await settle();
      ui.frame(1);
    };
    await target(0);
    await target(50);
    ui.frame(201);
    expect(owned.renderer.frame.commands[1]).toBe(0);
    ui.setMotion({ ...defaultPlatformMotion, animationScale: 0 });
    ui.frame(202);
    expect(owned.renderer.frame.commands[1]).toBe(50);
  });

  function Box({ x, ready }: { x: number; ready: () => void }) {
    useLayoutEffect(ready, [ready]);
    return <View transition={100} style={{ width: 20, height: 20, background: '#fff', translateX: x }} />;
  }
  const move = (ui: ReturnType<typeof createPortableUI>, x: number) =>
    new Promise<void>((ready) => ui.render(<Box x={x} ready={ready} />));
  it('scales new tweens per root and snaps active motion on the next frame', async () => {
    const a = await fixture(),
      b = await fixture();
    const x = (root: typeof a, time: number) => {
      root.ui.frame(time);
      return root.renderer.frame.commands[1];
    };
    try {
      const motion = { ...defaultPlatformMotion, animationScale: 2 };
      a.ui.setMotion(motion);
      motion.animationScale = 0;
      await Promise.all([move(a.ui, 0), move(b.ui, 0)]);
      for (const root of [a, b]) {
        expect(x(root, 0)).toBe(0);
      }
      await Promise.all([move(a.ui, 100), move(b.ui, 100)]);
      for (const root of [a, b]) expect(x(root, 1)).toBe(0);
      expect(x(a, 101)).toBeCloseTo(87.5);
      expect(x(b, 101)).toBe(100);
      const calculate = vi.spyOn(a.layout, 'calculate');
      a.ui.setMotion(motion);
      expect(x(a, 102)).toBe(100);
      a.ui.setMotion(defaultPlatformMotion);
      expect(x(a, 103)).toBe(100);
      expect(calculate).not.toHaveBeenCalled();
    } finally {
      a.ui.destroy();
      b.ui.destroy();
    }
    expect(() => a.ui.setMotion(defaultPlatformMotion)).toThrow(/destroyed/);
  });

  it('keeps host and application reduction requests independent and unsubscribes on destroy', async () => {
    const owned = await services();
    const unsubscribe = vi.fn();
    let notify!: (value: PlatformMotion) => void;
    const reduce = { ...defaultPlatformMotion, reducedMotion: true };
    const ui = createPortableUI({
      ...owned,
      host: {
        ...owned.host,
        subscribeMotion(listener) {
          notify = listener;
          listener(reduce);
          return unsubscribe;
        },
      },
    });
    const x = async (target: number) => {
      await move(ui, target);
      ui.frame(1);
      return owned.renderer.frame.commands[1];
    };
    try {
      expect(await x(0)).toBe(0);
      ui.setMotion(defaultPlatformMotion);
      expect(await x(10)).toBe(10);
      ui.setMotion(reduce);
      notify(defaultPlatformMotion);
      expect(await x(20)).toBe(20);
      ui.setMotion(defaultPlatformMotion);
      // Resume from the displayed endpoint, even for two commits at one timestamp.
      expect(await x(30)).toBe(20);
      expect(await x(40)).toBe(20);
      notify(reduce);
      expect(await x(50)).toBe(50);
      ui.setReducedMotion(false);
      expect(await x(60)).toBe(50);
      expect(await x(70)).toBe(50);
      notify({ ...reduce, animationScale: 0 });
      expect(await x(80)).toBe(80);
    } finally {
      ui.destroy();
      ui.destroy();
    }
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

it('disposes the surface if its initial motion subscription fails', async () => {
  const owned = await services();
  const dispose = vi.spyOn(owned.renderer, 'dispose');
  const destroy = vi.spyOn(owned.host, 'destroy');
  expect(() =>
    createPortableUI({
      ...owned,
      host: {
        ...owned.host,
        subscribeMotion() {
          throw new Error('subscription failed');
        },
      },
    }),
  ).toThrow('subscription failed');
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledTimes(1);
});

it('steps headless frames using an injected clock', () => {
  const host = createHeadlessHost({ width: 100, height: 100 }, { clock: { now: () => 123 } });
  const times: number[] = [];
  host.scheduler.requestFrame((t) => times.push(t));
  host.tick();
  host.scheduler.requestFrame((t) => times.push(t));
  host.tick(456);
  expect(times).toEqual([123, 456]);
});

it('never rewinds the manual clock or accepts nonfinite steps', () => {
  const clock = new ManualClock(5);
  expect(clock.advance(12)).toBe(17);
  expect(clock.set(18)).toBe(18);
  expect(() => clock.set(16)).toThrow();
  expect(() => clock.advance(Infinity)).toThrow();
  expect(clock.now()).toBe(18);
});

async function textFixture() {
  const owned = await services();
  const ids = new Set<number>();
  let count = 0;
  const nativeText: NativeTextProvider = {
    shape(value, style) {
      const id = ++count;
      ids.add(id);
      return { id, width: value.length * 5, height: style.size };
    },
    release(id) {
      expect(ids.delete(id)).toBe(true);
    },
    range() {
      return [[2, 0, 8, 10]];
    },
    carets() {
      return [0, 5, 10];
    },
  };
  owned.host.resize(400, 300, 2);
  const ui = createPortableUI({ ...owned, nativeText });
  return {
    ui,
    renderer: owned.renderer,
    ids,
    frame: () => ui.frame(),
    destroy() {
      ui.destroy();
      expect(ids.size).toBe(0);
    },
  };
}

it('releases transient caret runs and paints native selection before the run', async () => {
  const fixture = await textFixture();
  expect(fixture.ui.measureText('AB').offsets).toEqual([0, 5, 10]);
  expect(fixture.ids.size).toBe(0);
  fixture.ui.render(<Text nativeSelection={{ start: 0, end: 1, color: '#fff', caretColor: '#fff' }}>AB</Text>);
  await settle();
  fixture.frame();
  expect(fixture.renderer.frame.commands[0]).toBe(DrawOp.Rect);
  expect(fixture.renderer.frame.commands[DRAW_COMMAND_STRIDE]).toBe(DrawOp.TextRun);
  expect(fixture.renderer.frame.commands[DRAW_COMMAND_STRIDE + 4]).toBe(2);
  fixture.destroy();
});
function records(ui: Awaited<ReturnType<typeof textFixture>>) {
  const { commands } = ui.renderer.frame;
  const found: { op: string; x: number; y: number; id: number }[] = [];
  for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE) {
    const op = commands[at];
    if (op === DrawOp.Rect) found.push({ op: 'rect', x: nth(commands, at + 1), y: nth(commands, at + 2), id: 0 });
    if (op === DrawOp.TextRun)
      found.push({ op: 'text', id: nth(commands, at + 1), x: nth(commands, at + 2), y: nth(commands, at + 3) });
  }
  return found;
}

const text = (value: string, y: number) => ({ x: 5, y, height: 20, text: value, color: '#ff0000' });
const render = async (batch: TextBatchHandle) => {
  const fixture = await textFixture();
  fixture.ui.render(<TextBatch batch={batch} style={{ left: 10, top: 20, width: 100, height: 50, fontSize: 10 }} />);
  await settle();
  fixture.frame();
  return fixture;
};
it('a batch draws new content without a render, rectangles first and text centered in its row', async () => {
  const batch = new TextBatchHandle();
  const ui = await render(batch);
  assert.deepEqual(records(ui), []);
  batch.set({ rects: [{ x: 1, y: 2, width: 3, height: 4, color: '#00ff00' }], texts: [text('one', 0)] });
  ui.frame();
  assert.deepEqual(
    records(ui).map(({ op, x, y }) => [op, x, y]),
    [
      ['rect', 22, 44],
      ['text', 30, 50],
    ],
  );
  ui.destroy();
});

it('unchanged texts keep their shaped runs', async () => {
  const batch = new TextBatchHandle();
  const ui = await render(batch);
  batch.set({ rects: [], texts: [text('one', 0), text('two', 20)] });
  ui.frame();
  const [one, two] = exactly(records(ui), 2);
  batch.set({ rects: [], texts: [text('one', 0), text('twos', 20)] });
  ui.frame();
  const [same, other] = exactly(records(ui), 2);
  assert.equal(same.id, one.id);
  assert.notEqual(other.id, two.id);
  ui.destroy();
});

it('atlas caret stops preserve trailing and repeated whitespace', async () => {
  const { ui } = await fixture();
  const spaces = ui.measureText('  ');
  expect(spaces.offsets[1]).toBeGreaterThan(0);
  expect(spaces.width).toBeCloseTo(2 * nth(spaces.offsets, 1));
  const word = ui.measureText('A B');
  expect(word.offsets[2]).toBeGreaterThan(nth(word.offsets, 1));
  expect(word.offsets.at(-1)).toBe(word.width);
  ui.destroy();
});

it('preserves focus, current handlers and selection across replay', async ({ onTestFinished }) => {
  const owned = await services();
  const ui = createPortableUI({ ...owned, reducedMotion: true, profile: true });
  onTestFinished(() => ui.destroy());
  const original = vi.fn(),
    next = vi.fn();
  const show = async (selected: boolean, onPress: () => void) => {
    ui.render(
      <View>
        <View
          id="item"
          label="Item"
          selected={selected}
          onPress={onPress}
          style={{ width: 70, height: 40, background: '#118833' }}
        />
      </View>,
    );
    await vi.waitFor(() => {
      ui.frame();
      expect(owned.host.semantics.find((n) => n.id === 'item')?.selected).toBe(selected);
    });
  };
  await show(false, original);
  expect(ui.frame().profile?.walkedNodes).toBe(1);
  expect(ui.focus('item')).toBe(true);
  expect(ui.frame().profile?.walkedNodes).toBe(3);
  await show(true, next);
  expect(ui.frame().profile?.walkedNodes).toBe(1);
  expect(ui.activateFocused()).toBe(true);
  expect(next).toHaveBeenCalledOnce();
  expect(original).not.toHaveBeenCalled();
});

describe('layout invalidation', () => {
  it('reuses layout across equivalent renders and paint-only changes while updating hit geometry', async ({
    onTestFinished,
  }) => {
    const owned = await services();
    const ui = createPortableUI({ ...owned, profile: true });
    onTestFinished(() => ui.destroy());
    const calculate = vi.spyOn(owned.layout, 'calculate');
    const full = vi.spyOn(owned.layout, 'readLayouts');
    const moved = vi.spyOn(owned.layout, 'readChangedLayouts');
    const onLayout = vi.fn();
    async function paint(top: number, translateX: number, color: string, extra = false) {
      ui.render(
        <View style={{ width: 300, height: 120 }}>
          <View
            onLayout={onLayout}
            label="Target"
            onPress={() => {}}
            style={{ position: 'absolute', top, width: 50, height: 30, translateX, background: color }}
          />
          {extra && <View style={{ width: 10, height: 10 }} />}
        </View>,
      );
      await settle();
      const profile = present(ui.frame().profile, 'profile');
      await settle();
      return profile;
    }
    expect((await paint(0, 0, '#111111')).layoutPasses).toBe(1);
    expect(ui.isPointerOverUI({ x: 10, y: 10 })).toBe(true);
    expect(await paint(0, 0, '#111111')).toMatchObject({
      layoutPasses: 0,
      layoutMs: 0,
      readLayoutMs: 0,
      walkedNodes: 1,
      paintedNodes: 3,
    });
    expect((await paint(0, 100, '#ff0000')).layoutPasses).toBe(0);
    expect(ui.isPointerOverUI({ x: 10, y: 10 })).toBe(false);
    expect(ui.isPointerOverUI({ x: 110, y: 10 })).toBe(true);
    expect(calculate).toHaveBeenCalledTimes(1);
    expect(full).toHaveBeenCalledTimes(1);
    expect(moved).not.toHaveBeenCalled();
    expect(onLayout).toHaveBeenCalledTimes(1);
    expect((await paint(24, 100, '#ff0000')).layoutPasses).toBe(1);
    expect(moved).toHaveLastReturnedWith(1);
    expect(onLayout).toHaveBeenLastCalledWith({ x: 0, y: 24, width: 50, height: 30 });
    expect((await paint(24, 100, '#ff0000', true)).mountedNodes).toBe(4);
    expect((await paint(24, 100, '#ff0000')).mountedNodes).toBe(3);
    expect(full).toHaveBeenCalledTimes(3);
    expect(onLayout).toHaveBeenCalledTimes(2);
  });

  it('recollects regions that start or stop scrolling, and scrolls without measuring again', async ({
    onTestFinished,
  }) => {
    const owned = await services();
    const ui = createPortableUI({ ...owned, profile: true });
    onTestFinished(() => ui.destroy());
    const scroll = createScrollHandle();
    const show = async (overflow: 'hidden' | 'scroll') => {
      ui.render(
        <View scrollHandle={scroll} style={{ width: 100, height: 100, overflow }}>
          <View style={{ height: 300, flexShrink: 0 }}>
            <View label="row" onPress={() => {}} style={{ position: 'absolute', top: 150, width: 90, height: 30 }} />
          </View>
        </View>,
      );
      await settle();
      ui.frame();
    };
    await show('hidden');
    expect(scroll.getSnapshot().connected).toBe(false);
    await show('scroll');
    expect(scroll.getSnapshot()).toMatchObject({ connected: true, viewportHeight: 100, maxOffset: 200 });
    expect(ui.isPointerOverUI({ x: 10, y: 10 })).toBe(true);
    scroll.scrollTo(145);
    expect(ui.frame().profile?.layoutPasses).toBe(0);
    expect(scroll.getSnapshot().offset).toBe(145);
    expect(owned.host.semantics.find((n) => n.label === 'row')?.y).toBe(5);
    await show('hidden');
    expect(scroll.getSnapshot().connected).toBe(false);
    expect(ui.frame().profile?.layoutPasses).toBe(0);
    await show('scroll');
    expect(scroll.getSnapshot().connected).toBe(true);
  });

  it('remeasures text and responds independently to size, scale and readback failures', async ({ onTestFinished }) => {
    const owned = await services();
    const ui = createPortableUI({ ...owned, profile: true });
    onTestFinished(() => ui.destroy());
    async function label(text: string, fontSize: number) {
      ui.render(<Text style={{ fontFamily: ['default'], fontSize }}>{text}</Text>);
      await settle();
      return ui.frame().profile?.layoutPasses;
    }
    expect(await label('A', 12)).toBe(1);
    expect(await label('A', 12)).toBe(0);
    expect(await label('AB', 12)).toBe(1);
    expect(await label('AB', 18)).toBe(1);
    ui.setTextScale(1.5);
    expect(ui.frame().profile?.layoutPasses).toBe(1);
    owned.host.resize(400, 300, 2);
    expect(ui.frame().profile?.layoutPasses).toBe(1);
    owned.host.resize(420, 300, 2);
    vi.spyOn(owned.layout, 'readChangedLayouts').mockImplementationOnce(() => {
      throw new Error('read failed');
    });
    expect(() => ui.frame()).toThrow('read failed');
    expect(ui.frame().profile?.layoutPasses).toBe(1);
    expect(ui.frame().profile?.layoutPasses).toBe(0);
  });

  it('preserves per-frame calculations for layout hosts without a reuse contract', async ({ onTestFinished }) => {
    const owned = await services();
    Reflect.deleteProperty(owned.layout, 'canReuseLayout');
    const calculate = vi.spyOn(owned.layout, 'calculate');
    const ui = createPortableUI({ ...owned, profile: true });
    onTestFinished(() => ui.destroy());
    ui.render(<View />);
    await settle();
    ui.frame();
    expect(ui.frame().profile?.layoutPasses).toBe(1);
    expect(calculate).toHaveBeenCalledTimes(2);
  });
});

describe('virtual row focus feedback', () => {
  async function list() {
    const { ui, host } = await fixture();
    const handle = createVirtualListHandle();
    const rows = new Map<string | number, VirtualItemState>();
    const styles = new Map<string | number, VirtualItemState>();
    async function show(items: readonly (string | number)[] | null, height = 80) {
      rows.clear();
      styles.clear();
      ui.render(
        <View>
          <View id="outside" focusable label="Outside" style={{ width: 100, height: 20 }} />
          {items && (
            <VirtualList
              label="Rows"
              handle={handle}
              items={items}
              getItemLabel={(item) => typeof item + item}
              getItemKey={(item) => item}
              selectedKey={1}
              itemHeight={20}
              style={{ width: 100, height }}
              rowStyle={(item, _, state) => {
                styles.set(item, state);
                return {};
              }}
              renderItem={(item, _, state) => {
                rows.set(item, state);
                return null;
              }}
            />
          )}
        </View>,
      );
      await settle();
      ui.frame();
      await settle();
      ui.frame();
    }
    return { ui, host, handle, rows, styles, show };
  }

  it('reports actual focus separately from the tab stop and selection in both callbacks', async () => {
    const { ui, handle, rows, styles, show } = await list();
    try {
      await show([1, '1']);
      expect(rows.get(1)).toMatchObject({ active: true, selected: true, focused: false });
      const pending = handle.focusKey('1');
      ui.frame();
      expect(await pending).toBe(true);
      await settle();
      expect(rows.get('1')).toMatchObject({ active: true, selected: false, focused: true });
      expect(rows.get(1)).toMatchObject({ active: false, selected: true, focused: false });
      expect(styles).toEqual(rows);
      expect(ui.focus('outside')).toBe(true);
      await settle();
      expect(rows.get('1')).toMatchObject({ active: true, selected: false, focused: false });
      expect(styles).toEqual(rows);
    } finally {
      ui.destroy();
    }
  });

  it('does not restore stale focus after emptying, unmounting or collapsing a list', async () => {
    const { ui, host, handle, rows, show } = await list();
    try {
      const scenarios = [
        { items: [], height: 80 },
        { items: null, height: 80 },
        { items: [1], height: 0 },
      ];
      for (const { items, height } of scenarios) {
        await show([1]);
        const pending = handle.focusIndex(0);
        ui.frame();
        expect(await pending).toBe(true);
        await settle();
        expect(rows.get(1)?.focused).toBe(true);
        await show(items, height);
        await show([1]);
        expect(host.focused).toBeUndefined();
        expect(rows.get(1)).toMatchObject({ active: true, focused: false });
      }
    } finally {
      ui.destroy();
    }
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
it('a stationary tooltip listener can tear down the root before scroll presentation', async ({ onTestFinished }) => {
  const { NativeScrollPresentation } = await import('../src/platform/native-scroll.ts');
  const owned = await services();
  const presentation = new NativeScrollPresentation(
    () => {},
    () => 0,
    () => {},
  );
  const ui = createPortableUI({ ...owned, presentation });
  onTestFinished(ui.destroy);
  const paint = async (tooltip: string) => {
    ui.render(<View tooltip={tooltip} style={{ width: 80, height: 40 }} />);
    await settle();
    ui.frame();
  };
  await paint('Before');
  owned.host.dispatch({
    ...key(''),
    type: 'pointermove',
    pointerId: 1,
    pointerType: 'mouse',
    button: -1,
    buttons: 0,
    x: 20,
    y: 20,
  });
  expect(ui.tooltips.getSnapshot()?.text).toBe('Before');
  const publish = vi.spyOn(presentation, 'afterPaint');
  ui.tooltips.subscribe(() => {
    if (ui.tooltips.getSnapshot()?.text === 'After') ui.destroy();
  });
  await paint('After');
  expect(owned.host.destroyed).toBe(true);
  expect(publish).not.toHaveBeenCalled();
  expect(ui.tooltips.getSnapshot()).toBeUndefined();
});

it.for(['pointerup', 'pointercancel'] as const)(
  'keeps tooltips silent through captured touch moves and paints until %s',
  async (end, { onTestFinished }) => {
    const { ui, host } = await fixture();
    onTestFinished(ui.destroy);
    const moves: number[] = [];
    const draw = async (swap: boolean) => {
      ui.render(
        <View style={{ width: 160, height: 60, flexDirection: 'row' }}>
          <View
            tooltip="First"
            onPointerMove={(e) => moves.push(e.pointerId)}
            style={{ width: 80, height: 60, translateX: swap ? 80 : 0 }}
          />
          <View tooltip="Second" style={{ width: 80, height: 60, translateX: swap ? -80 : 0 }} />
        </View>,
      );
      await settle();
      ui.frame();
    };
    await draw(false);
    const mouse = {
      ...key(''),
      type: 'pointermove',
      pointerId: 1,
      pointerType: 'mouse',
      button: -1,
      buttons: 0,
      x: 20,
      y: 20,
    } as const;
    const touch = { ...mouse, pointerId: 2, pointerType: 'touch', button: 0, buttons: 1 };
    host.dispatch(mouse);
    expect(ui.tooltips.getSnapshot()?.text).toBe('First');
    const snapshots: (string | undefined)[] = [];
    onTestFinished(ui.tooltips.subscribe(() => snapshots.push(ui.tooltips.getSnapshot()?.text)));
    host.dispatch({ ...touch, type: 'pointerdown' });
    expect(host.hasPointerCapture(2)).toBe(true);
    host.dispatch({ ...touch, x: 110 });
    expect(moves.at(-1)).toBe(2);
    ui.frame();
    // A different pointer cannot take over the active touch route.
    host.dispatch(mouse);
    expect(moves.at(-1)).toBe(2);
    await draw(true);
    await draw(false);
    expect(snapshots).toEqual([undefined]);
    host.dispatch({ ...touch, type: end, x: 110, buttons: 0 });
    ui.frame();
    expect(ui.tooltips.getSnapshot()).toBeUndefined();
    host.dispatch({ ...mouse, x: 110 });
    expect(ui.tooltips.getSnapshot()?.text).toBe('Second');
  },
);

describe('canvas scroll thumb', () => {
  it.for(['top', 'bottom'] as const)(
    'drops elastic stretch and stale momentum at the %s edge under reduced motion',
    async (edge, { onTestFinished }) => {
      const owned = await services();
      const { host, renderer } = owned;
      const ui = createPortableUI({ ...owned, retainFrame: true });
      onTestFinished(ui.destroy);
      const scroll = createScrollHandle();
      const sign = edge === 'top' ? -1 : 1;
      const offset = edge === 'top' ? 0 : 300;
      ui.render(
        <ScrollArea label="Rows" scrollHandle={scroll} style={{ width: 200, height: 100 }}>
          <View style={{ height: 400, width: 200, flexShrink: 0, background: '#ddd' }} />
        </ScrollArea>,
      );
      await settle();
      scroll.scrollTo(offset);
      ui.frame(0);
      const position = () => {
        const { commands } = renderer.frame;
        for (let i = 0; i < commands.length; i += DRAW_COMMAND_STRIDE)
          if (commands[i] === DrawOp.Rect && commands[i + 4] === 400) return nth(commands, i + 2);
        throw new Error('Missing scroll content');
      };
      const wheel = (timeStamp: number, deltaY = 40 * sign) => {
        const preventDefault = vi.fn();
        host.dispatch({
          ...key(''),
          type: 'wheel',
          x: 20,
          y: 20,
          deltaX: 0,
          deltaY,
          deltaZ: 0,
          deltaMode: 0,
          elastic: true,
          timeStamp,
          preventDefault,
        });
        return preventDefault.mock.calls.length;
      };
      expect(wheel(1)).toBe(1);
      ui.frame(1);
      ui.frame(150);
      ui.frame(160);
      expect((position() + offset) * sign).toBeLessThan(0);
      ui.setReducedMotion(true);
      ui.frame(170);
      expect(position()).toBeCloseTo(-offset);
      expect(scroll.getSnapshot().offset).toBe(offset);
      expect(wheel(171)).toBe(0);
      expect(wheel(172, -15 * sign)).toBe(1);
      ui.frame(172);
      expect(scroll.getSnapshot().offset).toBe(offset - 15 * sign);
      ui.setReducedMotion(false);
      ui.setMotion({ ...defaultPlatformMotion, animationScale: 0 });
      expect(wheel(174)).toBe(1);
      ui.frame(174);
      expect(position()).toBeCloseTo(-offset);
      expect(wheel(175)).toBe(0);
      ui.setMotion(defaultPlatformMotion);
      ui.frame(180);
      expect(position()).toBeCloseTo(-offset);
      expect(wheel(190)).toBe(1);
      ui.frame(190);
      expect((position() + offset) * sign).toBeLessThan(0);
    },
  );
  async function region(prevent = false, boxNone = false, retainFrame = false, passive = false) {
    const owned = await services();
    const { renderer, host } = owned;
    const ui = createPortableUI({ ...owned, retainFrame, deferQuietPaint: () => true });
    const scroll = createScrollHandle();
    let presses = 0;
    let clock = 0;
    vi.spyOn(host.scheduler, 'now').mockImplementation(() => clock);
    const resize = (width: number, height = 400) =>
      ui.render(
        <ScrollArea
          pointerEvents={boxNone ? 'box-none' : undefined}
          label="Rows"
          scrollHandle={scroll}
          style={{ width, height: 100 }}
        >
          <View
            tooltip="Row"
            onPointerDown={prevent ? (e) => e.preventDefault() : undefined}
            onPress={passive ? undefined : () => presses++}
            style={{ height, width: 200, flexShrink: 0 }}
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
        if (commands[at] === DrawOp.Rect && commands[at + 3] === 8) return nth(commands, at + 8);
      return 0;
    };
    return {
      ui,
      scroll,
      pointer,
      alpha,
      host,
      resize,
      setTime: (time: number) => {
        clock = time;
      },
      presses: () => presses,
    };
  }
  it('suppresses the underlying tooltip on the visible thumb and throughout capture', async ({ onTestFinished }) => {
    const { pointer, ui } = await region();
    onTestFinished(ui.destroy);
    pointer('pointermove', 10, 100);
    expect(ui.tooltips.getSnapshot()?.text).toBe('Row');
    pointer('pointermove', 10);
    expect(ui.tooltips.getSnapshot()).toBeUndefined();
    pointer('pointerdown', 10);
    pointer('pointermove', 40, 100);
    ui.frame(1);
    expect(ui.tooltips.getSnapshot()).toBeUndefined();
  });
  it('drops a thumb grip when overflow disappears and does not resume it on regrowth', async ({ onTestFinished }) => {
    const { ui, host, resize, pointer, scroll } = await region();
    onTestFinished(ui.destroy);
    pointer('pointerdown', 10);
    expect(host.hasPointerCapture(1)).toBe(true);
    resize(200, 50);
    await settle();
    ui.frame(1);
    expect(host.hasPointerCapture(1)).toBe(false);
    resize(200);
    await settle();
    ui.frame(2);
    pointer('pointermove', 80);
    ui.frame(3);
    expect(scroll.getSnapshot().offset).toBe(0);
  });
  it.for(['opacity', 'ancestor display', 'ancestor input', 'disabled', 'empty track', 'clipped track'])(
    'cancels a captured thumb when its track becomes unavailable: %s',
    async (reason, { onTestFinished }) => {
      const { ui, host, pointer, scroll } = await region(false, false, true);
      onTestFinished(ui.destroy);
      const show = async (state: string, now: number) => {
        ui.render(
          <View
            pointerEvents={state === 'ancestor input' ? 'none' : 'auto'}
            style={{
              display: state === 'ancestor display' ? 'none' : 'flex',
              overflow: 'hidden',
              width: state === 'clipped track' ? 120 : 200,
              height: 100,
            }}
          >
            <ScrollArea
              label="Rows"
              scrollHandle={scroll}
              disabled={state === 'disabled'}
              style={{ width: 200, height: state === 'empty track' ? 20 : 100, opacity: state === 'opacity' ? 0 : 1 }}
            >
              <View style={{ height: 400, flexShrink: 0 }} />
            </ScrollArea>
          </View>,
        );
        await settle();
        ui.frame(now);
      };
      await show('', 1);
      pointer('pointerdown', 10);
      expect(host.hasPointerCapture(1)).toBe(true);
      await show(reason, 2);
      expect(host.hasPointerCapture(1)).toBe(false);
      pointer('pointermove', 80);
      await show('', 3);
      pointer('pointerup', 80);
      ui.frame(4);
      expect(scroll.getSnapshot().offset).toBe(0);
    },
  );
  it.for([1, 2])('maps a rotated thumb at scale %i and releases on loss', async (scale, { onTestFinished }) => {
    const owned = await services();
    const { host } = owned;
    const renderer = new RecordingRenderer({ version: 2 });
    const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
    Object.assign(host, { presentedTransforms: () => transforms });
    const ui = createPortableUI({ ...owned, renderer });
    onTestFinished(() => ui.destroy());
    const scroll = createScrollHandle();
    ui.render(
      <View layer style={{ width: 200, height: 100 }}>
        <ScrollArea label="Rows" scrollHandle={scroll} style={{ width: 200, height: 100 }}>
          <View style={{ width: 200, height: 400, flexShrink: 0 }} />
        </ScrollArea>
      </View>,
    );
    await vi.waitFor(() => {
      ui.frame(0);
      expect(scroll.getSnapshot().connected).toBe(true);
    });
    const id = nth(renderer.frame.commands, 1);
    transforms[id] = [0, 1, -scale, 0, 170, 0];
    ui.frame(1);
    const drag = (type: 'pointerdown' | 'pointermove', x: number) =>
      host.dispatch({
        ...key(''),
        type,
        pointerId: 3,
        isPrimary: true,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        x,
        y: 193,
      });
    const start = 170 - 62.5 * scale;
    drag('pointerdown', start);
    ui.frame(2);
    expect(scroll.getSnapshot().offset).toBe(200);
    drag('pointermove', start + 25);
    ui.frame(3);
    expect(scroll.getSnapshot().offset).toBe(scale === 1 ? 100 : 150);
    expect(host.hasPointerCapture(3)).toBe(true);
    delete transforms[id];
    ui.frame(4);
    expect(host.hasPointerCapture(3)).toBe(false);
  });
  it.for(['shrink', 'reflect', 'oblique', 'nested', 'edge'])(
    'releases a rotated thumb only when no track remains inside the presented clips: %s',
    async (change, { onTestFinished }) => {
      const owned = await services();
      const renderer = new RecordingRenderer({ version: 2 });
      const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
      Object.assign(owned.host, { presentedTransforms: () => transforms });
      const ui = createPortableUI({ ...owned, renderer, retainFrame: true });
      onTestFinished(ui.destroy);
      const scroll = createScrollHandle();
      const draw = async (height: number, now: number) => {
        ui.render(
          <View style={{ width: 200, height: 200, overflow: 'hidden' }}>
            <View layer style={{ width: 200, height, overflow: 'hidden', flexShrink: 0 }}>
              <ScrollArea layer label="Rows" scrollHandle={scroll} style={{ width: 200, height: 100 }}>
                <View style={{ width: 200, height: 400, flexShrink: 0 }} />
              </ScrollArea>
            </View>
          </View>,
        );
        await settle();
        ui.frame(now);
      };
      await draw(200, 0);
      const ids = [];
      for (let i = 0; i < renderer.frame.commands.length; i += DRAW_COMMAND_STRIDE)
        if (renderer.frame.commands[i] === DrawOp.LayerOpen) ids.push(nth(renderer.frame.commands, i + 1));
      expect(ids).toHaveLength(2);
      const clip = nth(ids, 0),
        track = nth(ids, 1);
      transforms[clip] = [1, 0, 0, 1, 0, 0];
      transforms[track] = [0, 1, -1, 0, 170, 0];
      ui.frame(1);
      const drag = (type: 'pointerdown' | 'pointermove', x: number) =>
        owned.host.dispatch({
          ...key(''),
          type,
          pointerId: 3,
          isPrimary: true,
          pointerType: 'mouse',
          button: 0,
          buttons: 1,
          x,
          y: 193,
        });
      drag('pointerdown', 160);
      // The grip itself is clipped, but a sliver of the track survives.
      if (change === 'reflect') transforms[clip] = [1, 0, 0, -1, 0, 190];
      await draw(190, 2);
      expect(owned.host.hasPointerCapture(3)).toBe(true);
      if (change === 'shrink') await draw(120, 3);
      else {
        if (change === 'reflect') transforms[clip] = [0, -1, -1, 0, 200, 120];
        // The track overlaps each clip separately, but their intersection is empty.
        if (change === 'nested') {
          transforms[track] = [0, 1, -1, 0, 250, 0];
          transforms[clip] = [1, 0, 0, 1, 210, 0];
        }
        // Overlapping axis-aligned bounds are not proof of positive area.
        if (change === 'oblique') transforms[track] = [1, 1, -1, 1, 80, -20];
        if (change === 'edge') transforms[track] = [0, 1, -1, 0, 170, 4];
        ui.frame(3);
      }
      expect(owned.host.hasPointerCapture(3)).toBe(false);
      drag('pointermove', 90);
      ui.frame(4);
      expect(scroll.getSnapshot().offset).toBe(0);
    },
  );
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
  it.each([{ display: 'none' as const }, { opacity: 0 }])('retains a hidden scroll subtree: %o', async (style) => {
    const owned = await services();
    const ui = createPortableUI({ ...owned, retainFrame: true });
    const draw = async (hidden: boolean) => {
      ui.render(
        <View style={hidden ? style : {}}>
          <ScrollArea label="Rows" style={{ width: 200, height: 100 }}>
            <View style={{ height: 400, flexShrink: 0 }} />
          </ScrollArea>
        </View>,
      );
      await settle();
    };
    try {
      await draw(false);
      ui.frame(0);
      await draw(true);
      ui.frame(100);
      const begin = vi.spyOn(owned.renderer, 'begin');
      ui.frame(600);
      ui.frame(700);
      expect(begin).not.toHaveBeenCalled();
    } finally {
      ui.destroy();
    }
  });
  it('repaints a partially faded held thumb without needing hover handlers or maintenance', async ({
    onTestFinished,
  }) => {
    const { ui, alpha, pointer, setTime, resize } = await region(false, false, true, true);
    onTestFinished(() => ui.destroy());
    const full = alpha();
    // Move the track under a stationary pointer. The hold starts in the
    // post-paint hit test, without another host event to invalidate the frame.
    pointer('pointermove', 10, 213);
    resize(220);
    await settle();
    ui.frame(550);
    expect(alpha()).toBeGreaterThan(0);
    expect(alpha()).toBeLessThan(full);
    ui.frame(560);
    expect(alpha()).toBe(full);
    setTime(1540);
    expect(ui.frame(2100).drawCalls).toBe(0);
    pointer('pointermove', 10, 20);
    ui.frame(2200);
    expect(alpha()).toBe(full);
    ui.frame(3200);
    expect(alpha()).toBe(0);
  });
  it('retains a resting thumb but wakes for the fade even when maintenance is postponed', async ({
    onTestFinished,
  }) => {
    const { ui, alpha, scroll } = await region(false, false, true);
    onTestFinished(() => ui.destroy());
    const full = alpha();
    expect(full).toBeGreaterThan(0);
    expect(ui.frame(100).drawCalls).toBe(0);
    ui.frame(550);
    expect(alpha()).toBeGreaterThan(0);
    expect(alpha()).toBeLessThan(full);
    ui.frame(950);
    expect(alpha()).toBe(0);
    expect(ui.frame(951).drawCalls).toBe(0);
    scroll.scrollTo(80);
    ui.frame(1000);
    expect(alpha()).toBe(full);
    ui.frame(2500);
    expect(alpha()).toBe(0);
  });
  it('restores the thumb during elastic motion at a clamped boundary and rests after the bounce', async ({
    onTestFinished,
  }) => {
    const { ui, host, scroll, alpha } = await region(false, false, true);
    onTestFinished(() => ui.destroy());
    const full = alpha();
    ui.frame(1100);
    expect(alpha()).toBe(0);
    const pull = (timeStamp: number) => {
      const preventDefault = vi.fn();
      host.dispatch({
        ...key(''),
        type: 'wheel',
        x: 20,
        y: 20,
        deltaX: 0,
        deltaY: -40,
        deltaZ: 0,
        deltaMode: 0,
        elastic: true,
        timeStamp,
        preventDefault,
      });
      expect(preventDefault).toHaveBeenCalledOnce();
      ui.frame(timeStamp);
      expect(scroll.getSnapshot().offset).toBe(0);
      expect(alpha()).toBe(full);
    };
    pull(1200);
    pull(1850);
    ui.frame(2000);
    ui.frame(3000);
    expect(alpha()).toBe(full);
    ui.frame(3400);
    expect(alpha()).toBe(full);
    ui.frame(4000);
    expect(alpha()).toBe(0);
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
  ui.setMotion({ ...defaultPlatformMotion, animationScale: 0 });
  ui.frame(241);
  expect(renderer.frame.commands[1]).toBe(100);
  ui.setMotion(defaultPlatformMotion);
  ui.frame(242);
  expect(renderer.frame.commands[1]).toBe(100);
  move(50);
  await settle();
  ui.frame(250);
  expect(renderer.frame.commands[1]).toBe(50);
  ui.destroy();
});

test('pixel snapping keeps flat hairlines visible within the batch at fractional scale', async ({ onTestFinished }) => {
  const ui = await batchFixture(1.5);
  onTestFinished(ui.destroy);
  const geometry = {
    x: [1.25, 0, 99.875, 100],
    y: [0, 1.25, 49.875, 0],
    width: [0.125, 3.25, 1, 1],
    height: [3.25, 0.125, 1, 1],
    colorIndex: [0, 0, 0, 0],
  };
  const draw = (options: object) => ui.render(batch(['#ff0000'], { ...geometry, ...options }));
  await draw({});
  assert.deepEqual(rects(ui)[0], [16.875, 30, 0.1875, 4.875, 255, 1]);
  await draw({ pixelSnap: true });
  assert.deepEqual(rects(ui), [
    [17, 30, 1, 5, 255, 1],
    [15, 32, 5, 1, 255, 1],
    [164, 104, 1, 1, 255, 1],
  ]);
  await draw({ pixelSnap: true, radius: 1 });
  assert.deepEqual(rects(ui)[0], [16.875, 30, 0.1875, 4.875, 255, 1]);
});

test('snapped edge dividers prefer whole pixels inside fractional batch bounds', () => {
  const spans = (size: number) => {
    const boxes: number[][] = [];
    rectsOneByOne(
      {
        rect(x, y, w, h) {
          boxes.push([x, y, w, h]);
        },
      },
      {
        originX: 0.25,
        originY: 0.75,
        scale: 1,
        right: size,
        bottom: size,
        radius: 0,
        pixelSnap: true,
        count: 2,
        colors: [[1, 1, 1, 1]],
        colorIndex: [0, 0],
        x: [0, size - 0.1],
        y: [0, size - 0.1],
        width: [0.1, 0.1],
        height: [0.1, 0.1],
      },
    );
    return boxes;
  };
  assert.deepEqual(spans(100), [
    [1, 1, 1, 1],
    [99, 99, 1, 1],
  ]);
  assert.deepEqual(spans(0.5), [
    [0.25, 0.75, 0.5, 0.5],
    [0.25, 0.75, 0.5, 0.5],
  ]);
});

test('snapped hairlines use accumulated placement on the surface, not the layer grid', async ({ onTestFinished }) => {
  const owned = await services();
  const renderer = new RecordingRenderer({ version: 2 });
  const ui = createPortableUI({ ...owned, renderer, reducedMotion: true });
  onTestFinished(() => ui.destroy());
  ui.render(
    <View layer style={{ width: 120, height: 80, translateX: 0.125, translateY: 0.25 }}>
      {batch(['#fff'], {
        layer: true,
        pixelSnap: true,
        style: { width: 80, height: 60, translateX: 0.125, translateY: 0.5 },
        x: [1],
        y: [1],
        width: [0.1],
        height: [0.1],
      })}
    </View>,
  );
  await settle();
  ui.frame();
  const data = renderer.frame.commands;
  const at = 2 * DRAW_COMMAND_STRIDE;
  expect(data[at]).toBe(DrawOp.Rect);
  expect([...data.slice(at + 1, at + 5)]).toEqual([0.75, 1.25, 1, 1]);
});
