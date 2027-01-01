import { readFile } from 'node:fs/promises';
import { useLayoutEffect, type ReactNode } from 'react';
import { afterEach, expect, expectTypeOf, test, vi } from 'vitest';
import {
  View,
  VirtualList,
  createVirtualListHandle,
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  FontBook,
  RecordingRenderer,
  type ViewProps,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

const roots = new Set<ReturnType<typeof createPortableUI>>();
afterEach(() => {
  for (const root of roots) root.destroy();
  roots.clear();
});
function Commit({ ready, children }: { ready: () => void; children: ReactNode }) {
  useLayoutEffect(ready, [ready]);
  return children;
}
async function setup(retainFrame = false, renderer = new RecordingRenderer()) {
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const host = createHeadlessHost({ width: 400, height: 300 });
  const root = createPortableUI({
    retainFrame,
    layout,
    host,
    renderer,
    fonts: new FontBook(),
  });
  roots.add(root);
  const paint = () => root.frame(0);
  async function show(children: ReactNode) {
    await new Promise<void>((resolve) => root.render(<Commit ready={resolve}>{children}</Commit>));
    paint();
  }
  const focused = () => host.semantics.find((n) => n.key === host.focused)?.id;
  return { root, host, show, paint, focused, layout };
}
const item = (id: string, props: ViewProps = {}) => (
  <View key={id} id={id} label={id} focusable style={{ width: 40, height: 20 }} {...props} />
);

test('waits for three paints and lets the latest request or an exact cancellation win', async () => {
  const { root, show, paint, focused } = await setup();
  expect(root.focus('late')).toBe(false);
  paint();
  paint();
  await show(item('late'));
  expect(focused()).toBe('late');
  root.focus('expired');
  paint();
  paint();
  paint();
  await show([item('late'), item('expired')]);
  expect(focused()).toBe('late');
  root.focus('next');
  root.cancelFocus('next');
  await show([item('late'), item('next')]);
  expect(focused()).toBe('late');
  root.focus('ignored');
  root.focus('winner');
  root.cancelFocus('ignored');
  await show([item('late'), item('ignored'), item('winner')]);
  expect(focused()).toBe('winner');
});

test('focusWithin remembers the previous member, otherwise preferring a reachable collection item', async () => {
  const { root, show, focused } = await setup();
  const scene = (...children: ReactNode[]) =>
    show(
      <View>
        {item('outside')}
        <View id="part" focusScope>
          {children}
        </View>
      </View>,
    );
  expect(root.focusWithin('part')).toBe(false);
  await scene(item('tool'), item('previous', { role: 'treeitem', tabIndex: -1 }), item('active', { role: 'treeitem' }));
  expect(focused()).toBe('active');
  expect(root.focused().within('part')).toBe(true);
  root.focus('tool');
  root.focus('outside');
  expect(root.focused().within('part')).toBe(false);
  expect(root.focusWithin('part')).toBe(true);
  expect(focused()).toBe('tool');
  root.focus('outside');
  await scene(item('other'));
  root.focusWithin('part');
  expect(focused()).toBe('other');
  root.focusWithin('absent');
  root.cancelFocus('absent');
  await show(<View id="absent">{item('inside')}</View>);
  expect(focused()).toBeUndefined();
});

test('restore only targets the original control and is inert after teardown', async () => {
  const { root, host, show, focused } = await setup();
  await show([item('a'), item('b')]);
  const none = root.focused();
  expect(none.none).toBe(true);
  root.focus('a');
  const first = root.focused();
  root.focus('b');
  first.restore();
  expect(focused()).toBe('a');
  none.restore();
  expect(focused()).toBeUndefined();
  await show(item('b'));
  await show([item('a'), item('b')]);
  root.focus('b');
  first.restore();
  expect(focused()).toBeUndefined();
  const focus = vi.spyOn(host, 'focus');
  root.destroy();
  first.restore();
  expect(focus).not.toHaveBeenCalled();
});

test('accepted pointer down captures focus before blur, ignoring secondary pointers', async () => {
  const { root, host, show, focused } = await setup();
  const press = vi.fn(() => {
    expect(root.focused().none).toBe(true);
    root.focusedBeforePress().restore();
  });
  await show([item('press', { onPress: press }), item('a')]);
  root.focus('a');
  const pointer = { x: 10, y: 10, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  host.dispatch({ ...pointer, type: 'pointerdown' });
  host.dispatch({ ...pointer, type: 'pointerdown', pointerId: 2, isPrimary: false });
  host.dispatch({ ...pointer, type: 'pointerup' });
  expect(press).toHaveBeenCalledOnce();
  expect(focused()).toBe('a');
});

test('explicit modal requests beat autoFocus and a background control cannot take focus', async () => {
  const { root, show, paint, host, focused } = await setup();
  await show(item('background'));
  root.focus('background');
  root.focus('primary');
  await show(
    <View>
      {item('background')}
      <View modal>
        {item('cancel', { autoFocus: true })}
        {item('primary')}
      </View>
    </View>,
  );
  expect(focused()).toBe('primary');
  expect(root.focus('background')).toBe(false);
  paint();
  expect(focused()).toBe('primary');
  await show(item('initial', { autoFocus: true }));
  expect(focused()).toBe('initial');
  host.focus(undefined);
  paint();
  expect(focused()).toBeUndefined();
});

test('presentation nodes answer hotkeys but are not announced or tab stops', async () => {
  const { show, host, focused } = await setup();
  const close = vi.fn();
  await show(
    <View>
      {item('dismiss', { role: 'presentation', hotkey: 'Escape', onPress: close })}
      <View role="tree" label="Files">
        {item('file', { role: 'treeitem' })}
      </View>
    </View>,
  );
  expect(host.semantics.map((n) => n.role)).toEqual(['tree', 'treeitem']);
  expect(host.semantics[1]?.parent).toBe(host.semantics[0]?.key);
  host.dispatch({ type: 'keydown', key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
  host.dispatch({ type: 'keydown', key: 'Tab' });
  expect(focused()).toBe('file');
});

test('skips a permanently clipped control but reveals a scrolled row on Tab', async () => {
  const { host, root, show, paint, focused } = await setup();
  const handle = createScrollHandle();
  await show(
    <View>
      <View style={{ width: 80, height: 30, overflow: 'hidden' }}>
        {item('hidden', { style: { position: 'absolute', top: 60, width: 30, height: 20 } })}
      </View>
      <View scrollHandle={handle} style={{ width: 80, height: 40, overflow: 'scroll' }}>
        {item('row', { style: { position: 'absolute', top: 80, width: 30, height: 20 } })}
      </View>
    </View>,
  );
  expect(root.focus('hidden')).toBe(false);
  host.dispatch({ type: 'keydown', key: 'Tab' });
  expect(focused()).toBe('row');
  paint();
  expect(handle.getSnapshot().offset).toBe(60);
});

test('treats native null focus keys as blur', async () => {
  const { show, root, host } = await setup();
  await show(item('first'));
  root.focus('first');
  host.dispatch({ type: 'focus', key: null });
  expect(root.focused().none).toBe(true);
});

test('reveals a row through the visible part of a clipped scroll region', async () => {
  const { show, root, paint } = await setup();
  const scroll = createScrollHandle();
  await show(
    <View style={{ height: 30, width: 100, overflow: 'hidden' }}>
      <View style={{ height: 80, width: 100, flexShrink: 0, overflow: 'scroll' }} scrollHandle={scroll}>
        {item('below', { style: { position: 'absolute', top: 110, width: 40, height: 20 } })}
        <View style={{ height: 200, flexShrink: 0 }} />
      </View>
    </View>,
  );
  expect(root.focus('below')).toBe(true);
  paint();
  expect(scroll.getSnapshot().offset).toBe(100);
});

test('a failed virtual row promise cannot transfer focus when the row appears', async () => {
  const { root, show, paint, host } = await setup();
  const handle = createVirtualListHandle();
  const list = (hidden: boolean) => (
    <VirtualList
      label="Rows"
      handle={handle}
      items={['one', 'two']}
      itemHeight={20}
      getItemKey={(v) => v}
      getItemLabel={(v) => v}
      renderItem={() => null}
      rowStyle={{ opacity: hidden ? 0 : 1 }}
      style={{ width: 80, height: 40 }}
    />
  );
  await show(list(true));
  const promise = handle.focusIndex(1);
  paint();
  expect(await promise).toBe(false);
  expect(root.focused().none).toBe(true);
  await show(list(false));
  expect(host.focused).toBeUndefined();
  const actual = handle.focusIndex(1);
  paint();
  expect(await actual).toBe(true);
  expect(host.semantics.find((n) => n.key === host.focused)?.label).toBe('two');
});

test('does not carry an inaccessible background scope through modal dismissal', async () => {
  const { show, root, focused } = await setup();
  const part = (
    <View id="part" focusScope>
      {item('inside')}
    </View>
  );
  await show(
    <View>
      {part}
      <View modal>{item('dialog')}</View>
    </View>,
  );
  expect(focused()).toBe('dialog');
  expect(root.focusWithin('part')).toBe(false);
  await show(<View>{part}</View>);
  expect(focused()).not.toBe('inside');
});

test('blur sees the incoming focus and may redirect it without a stale callback', async () => {
  const { show, root, focused } = await setup();
  const seen: string[] = [];
  const stale = vi.fn();
  await show([
    item('first', {
      onBlur() {
        seen.push(root.focused().id ?? '');
        root.focus('redirect');
      },
    }),
    item('next', { onFocus: stale }),
    item('redirect'),
  ]);
  root.focus('first');
  root.focus('next');
  expect(seen).toEqual(['next']);
  expect(focused()).toBe('redirect');
  expect(stale).not.toHaveBeenCalled();
});

test('unrelated focus and suspension revoke a waiting request', async () => {
  const { host, root, focused, show, paint } = await setup();
  await show(item('one'));
  root.focus('late');
  host.dispatch({ type: 'keydown', key: 'Tab' });
  await show([item('one'), item('late')]);
  expect(focused()).toBe('one');
  root.focus('other');
  host.resize(0, 0);
  paint();
  host.resize(400, 300);
  await show(item('other'));
  expect(root.focused().none).toBe(true);
});

test.each(['modal', 'autoFocus'])('a %s fallback does not consume a delayed explicit request', async (policy) => {
  const { root, show, focused } = await setup();
  const scene = (ready: boolean) =>
    show(
      <View modal={policy === 'modal'}>
        {item('fallback', { autoFocus: policy === 'autoFocus' })}
        {ready && item('late')}
      </View>,
    );
  root.focus('late');
  await scene(false);
  expect(focused()).toBe('fallback');
  await scene(true);
  expect(focused()).toBe('late');
});

test('a fallback callback can cancel a waiting request', async () => {
  const { root, show, focused } = await setup();
  root.focus('late');
  await show(item('early', { autoFocus: true, onFocus: () => root.cancelFocus('late') }));
  await show([item('early'), item('late')]);
  expect(focused()).toBe('early');
});

test('shares reveal across nested scroll limits under a fixed mask', async () => {
  const { show, root, paint, focused } = await setup();
  const outer = createScrollHandle();
  const inner = createScrollHandle();
  await show(
    <View style={{ height: 30, width: 100, overflow: 'hidden' }}>
      <View style={{ height: 100, width: 100, flexShrink: 0, overflow: 'scroll' }} scrollHandle={outer}>
        <View style={{ height: 200, width: 100, flexShrink: 0, overflow: 'scroll' }} scrollHandle={inner}>
          {item('nested', { style: { position: 'absolute', top: 180, width: 40, height: 20 } })}
          {item('unreachable', { style: { position: 'absolute', top: 370, width: 40, height: 20 } })}
          <View style={{ height: 400, flexShrink: 0 }} />
        </View>
      </View>
    </View>,
  );
  expect(root.focus('unreachable')).toBe(false);
  expect(root.focus('nested')).toBe(true);
  paint();
  expect(focused()).toBe('nested');
  expect(outer.getSnapshot().offset + inner.getSnapshot().offset).toBe(170);
});

test('idle frames still expire pending focus requests', async () => {
  const { root, show, paint, focused } = await setup(true);
  await show(item('first'));
  paint();
  expect(root.focus('late')).toBe(false);
  paint();
  paint();
  paint();
  await show([item('first'), item('late')]);
  expect(focused()).not.toBe('late');
});

test('reveals and rejects focus targets in the rotated viewport’s coordinate system', async () => {
  const renderer = new RecordingRenderer({ version: 2 });
  const { host, root, show, paint } = await setup(false, renderer);
  const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
  Object.assign(host, { presentedTransforms: () => transforms });
  const scroll = createScrollHandle();
  await show(
    <View layer scrollHandle={scroll} style={{ width: 100, height: 100, overflow: 'scroll' }}>
      <View layer id="moving" label="Moving" focusable style={{ width: 40, height: 20, flexShrink: 0 }} />
      <View style={{ height: 400, flexShrink: 0 }} />
    </View>,
  );
  const viewport = nth(renderer.frame.commands, 1);
  const child = present(
    host.semantics.find((n) => n.id === 'moving'),
    'semantics match',
  ).key;
  transforms[viewport] = [0, 1, -1, 0, 300, 0];
  transforms[child] = [0, 1, -1, 0, 120, 120];
  paint();
  expect(root.focus('moving')).toBe(false);
  root.cancelFocus('moving');
  transforms[child] = [0, 1, -1, 0, 120, 10];
  paint();
  expect(root.focus('moving')).toBe(true);
  paint();
  expect(scroll.getSnapshot().offset).toBe(100);
});

test('projects each nested scroll axis independently for focus and Tab', async () => {
  const renderer = new RecordingRenderer({ version: 2 });
  const { host, root, focused, show, paint } = await setup(false, renderer);
  const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
  Object.assign(host, { presentedTransforms: () => transforms });
  const outer = createScrollHandle();
  const inner = createScrollHandle();
  await show(
    <View scrollHandle={outer} style={{ width: 100, height: 100, overflow: 'scroll' }}>
      <View style={{ height: 150, flexShrink: 0 }} />
      <View
        layer
        id="inner"
        role="region"
        scrollHandle={inner}
        style={{ width: 100, height: 100, flexShrink: 0, overflow: 'scroll' }}
      >
        {item('blocked', { style: { position: 'absolute', left: 100, top: 160, width: 20, height: 20 } })}
        {item('row', { style: { position: 'absolute', top: 160, width: 20, height: 20 } })}
        <View style={{ height: 300, flexShrink: 0 }} />
      </View>
      <View style={{ height: 50, flexShrink: 0 }} />
    </View>,
  );
  const viewport = present(
    host.semantics.find((n) => n.id === 'inner'),
    'semantics match',
  ).key;
  transforms[viewport] = [0, 1, -1, 0, 100, 150];
  paint();
  expect(root.focus('blocked')).toBe(false);
  expect(root.focus('row')).toBe(true);
  paint();
  expect(outer.getSnapshot().offset).toBe(70);
  expect(inner.getSnapshot().offset).toBe(80);
  transforms[viewport] = [0, 1, -1, 0, 100, 80];
  host.dispatch({ type: 'focus', key: null });
  paint();
  host.dispatch({ type: 'keydown', key: 'Tab' });
  expect(focused()).toBe('row');
});

test('rejects an oblique control whose bounding box alone overlaps a fixed clip', async () => {
  const { host, root, show, paint } = await setup(false, new RecordingRenderer({ version: 2 }));
  const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
  Object.assign(host, { presentedTransforms: () => transforms });
  await show(
    <View style={{ width: 100, height: 100, overflow: 'hidden' }}>
      {item('corner', { layer: true, style: { width: 20, height: 20 } })}
    </View>,
  );
  const child = present(
    host.semantics.find((n) => n.id === 'corner'),
    'semantics match',
  ).key;
  const s = Math.SQRT1_2;
  transforms[child] = [s, s, -s, s, 110, 97];
  paint();
  expect(root.focus('corner')).toBe(false);
  transforms[child] = [s, s, -s, s, 110, 85];
  paint();
  expect(root.focus('corner')).toBe(true);
});

test('preserves a visible control when a rotated viewport crosses a clip corner', async () => {
  const { host, root, show, paint, focused } = await setup(false, new RecordingRenderer({ version: 2 }));
  const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
  Object.assign(host, { presentedTransforms: () => transforms });
  await show(
    <View style={{ width: 100, height: 100, overflow: 'hidden' }}>
      <View layer role="region" id="viewport" style={{ width: 60, height: 80, overflow: 'hidden' }}>
        {item('visible', { style: { width: 20, height: 20 } })}
      </View>
    </View>,
  );
  const viewport = present(
    host.semantics.find((n) => n.id === 'viewport'),
    'semantics match',
  ).key;
  const angle = Math.PI / 18;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  transforms[viewport] = [c, -s, s, c, 90, 100 - 10 / Math.tan(angle)];
  paint();
  expect(root.focus('visible')).toBe(true);
  host.dispatch({ type: 'focus', key: null });
  host.dispatch({ type: 'keydown', key: 'Tab' });
  expect(focused()).toBe('visible');
});

test('distinguishes a tiny transformed control from edge-only contact', async () => {
  const { host, root, show, paint } = await setup(false, new RecordingRenderer({ version: 2 }));
  const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
  Object.assign(host, { presentedTransforms: () => transforms });
  await show(
    <View style={{ width: 100, height: 100, overflow: 'hidden' }}>
      {item('tiny', { layer: true, style: { width: 20, height: 20 } })}
    </View>,
  );
  const child = present(
    host.semantics.find((n) => n.id === 'tiny'),
    'semantics match',
  ).key;
  transforms[child] = [0, -1e-8, 1e-8, 0, 100, 50];
  paint();
  expect(root.focus('tiny')).toBe(false);
  transforms[child] = [0, -1e-8, 1e-8, 0, 100 - 1e-7, 50];
  paint();
  expect(root.focus('tiny')).toBe(true);
});

test('reveals positive area instead of accepting rounded edge contact in nested scrollers', async () => {
  const { host, root, show, paint } = await setup(false, new RecordingRenderer({ version: 2 }));
  const transforms: Record<number, readonly [number, number, number, number, number, number]> = {};
  Object.assign(host, { presentedTransforms: () => transforms });
  const outer = createScrollHandle();
  const inner = createScrollHandle();
  const box = { width: 60, height: 60, flexShrink: 0 } as const;
  await show(
    <View style={{ ...box, overflow: 'hidden' }}>
      <View layer role="region" id="outer" scrollHandle={outer} style={{ ...box, overflow: 'scroll' }}>
        <View layer role="region" id="inner" scrollHandle={inner} style={{ ...box, overflow: 'scroll' }}>
          {item('target', { layer: true, style: box })}
          <View style={{ height: 120, flexShrink: 0 }} />
        </View>
        <View style={{ height: 120, flexShrink: 0 }} />
      </View>
    </View>,
  );
  const key = (id: string) =>
    present(
      host.semantics.find((n) => n.id === id),
      'semantics match',
    ).key;
  const c = Math.cos(Math.PI / 4),
    s = Math.sin(Math.PI / 4);
  transforms[key('outer')] = [c, s, -s, c, 40, -40];
  transforms[key('inner')] = [c, s, -s, c, 40, -20];
  transforms[key('target')] = [1, 0, 0, 1, -20, 80];
  paint();
  expect(root.focus('target')).toBe(true);
  paint();
  const offset = inner.getSnapshot().offset + outer.getSnapshot().offset;
  expect(offset * c).toBeGreaterThan(20);
  expect(offset * s).toBeLessThan(80);
});

test('scroll-only hit and focus geometry agrees with a forced Yoga calculation', async () => {
  async function trace(force: boolean) {
    const { root, layout, show, paint, focused, host } = await setup();
    if (force) Object.defineProperty(layout, 'canReuseLayout', { value: false });
    const calculate = vi.spyOn(layout, 'calculate');
    const scroll = createScrollHandle();
    const hits: string[] = [];
    await show(
      <View scrollHandle={scroll} style={{ width: 100, height: 40, overflow: 'scroll' }}>
        {[0, 1, 2, 3].map((i) =>
          item('row' + i, { onPress: () => hits.push('row' + i), style: { height: 20, width: 80, flexShrink: 0 } }),
        )}
      </View>,
    );
    calculate.mockClear();
    scroll.scrollTo(40);
    paint();
    const pointer = { x: 10, y: 10, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    host.dispatch({ ...pointer, type: 'pointerdown' });
    host.dispatch({ ...pointer, type: 'pointerup' });
    expect(root.focus('row2')).toBe(true);
    paint();
    if (force) expect(calculate).toHaveBeenCalled();
    else expect(calculate).not.toHaveBeenCalled();
    return { hits, focused: focused(), y: host.semantics.find((n) => n.id === focused())?.y };
  }
  const incremental = await trace(false);
  expect(incremental).toEqual({ hits: ['row2'], focused: 'row2', y: 0 });
  expect(await trace(true)).toEqual(incremental);
});

test('View props stay an interface that applications can extend', () => {
  interface Card extends ViewProps {
    title: string;
  }
  expectTypeOf<Card>().toExtend<ViewProps>();
  expectTypeOf<() => void>().toExtend<ViewProps['onPress']>();
  expectTypeOf<{ role: 'heading'; level: 7 }>().not.toExtend<ViewProps>();
});

test('headings carry levels and only links enter the tab order', async () => {
  const { show, host, focused } = await setup();
  const press = vi.fn();
  await show(
    <View>
      <View role="heading" level={2} label="Contents" style={{ height: 20 }} />
      <View role="link" id="first" href="#first" label="First" style={{ height: 20 }} />
      <View role="link" id="next" href="/next" label="Next" onPress={press} style={{ height: 20 }} />
    </View>,
  );
  expect(host.semantics).toMatchObject([
    { role: 'heading', level: 2, tabIndex: -1 },
    { role: 'link', href: '#first' },
    { role: 'link', href: '/next' },
  ]);
  host.dispatch({ type: 'keydown', key: 'Tab' });
  expect(focused()).toBe('first');
  host.dispatch({ type: 'keydown', key: 'Tab' });
  expect(focused()).toBe('next');
  host.dispatch({ type: 'keydown', key: ' ' });
  expect(press).not.toHaveBeenCalled();
  host.dispatch({ type: 'keydown', key: 'Enter' });
  expect(press).toHaveBeenCalledTimes(1);
});
