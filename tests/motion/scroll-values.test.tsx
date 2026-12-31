import { NativeScrollPresentation } from '../../src/platform/native-scroll.ts';
import { expect, test } from 'vitest';
import { createScrollHandle, DrawOp, ScrollArea, useAnimatedValue, View } from '../../src/core.ts';
import { commands, createMotionHarness } from '../support/motion-harness.ts';
import { present } from '../../src/present.ts';
import { nth } from '../support/narrow.ts';

const viewport = { width: 100, height: 100 };
const content = <View style={{ width: 100, height: 400 }} />;

test('scrollValue follows settled and clamped offset before an earlier sibling draws, without a second frame', async () => {
  const ui = createMotionHarness({ retainFrame: true });
  const scroll = createScrollHandle();
  let value!: ReturnType<typeof useAnimatedValue>;
  let renders = 0;
  function Panel({ attached = true }: { attached?: boolean }) {
    renders++;
    value = useAnimatedValue(0);
    return (
      <View>
        <View style={{ width: 40, height: 20, translateY: value.linear(-0.5), background: '#fff' }} />
        {attached && (
          <ScrollArea label="Rows" style={viewport} scrollHandle={scroll} scrollValue={value}>
            {content}
          </ScrollArea>
        )}
      </View>
    );
  }
  scroll.scrollTo(20);
  await ui.render(<Panel />);
  expect(value.value).toBe(20);
  const mounted = renders;
  const unsubscribe = scroll.subscribe(() => {
    if (scroll.getSnapshot().offset === 40) scroll.scrollBy(10);
  });
  scroll.scrollTo(40);
  expect(nth(commands(ui.frame(), DrawOp.Rect), 0)[2]).toBe(-25);
  expect(value.value).toBe(50);
  expect(ui.root.frame().drawCalls).toBe(0);
  scroll.scrollTo(1000);
  ui.frame();
  expect(value.value).toBe(300);
  expect(renders).toBe(mounted);
  unsubscribe();
  await ui.render(<Panel attached={false} />);
  value.snapTo(16);
  expect(nth(commands(ui.frame(), DrawOp.Rect), 0)[2]).toBe(-8);
  ui.destroy();
});

test('a scroll subscription cannot replace the offset or start an animation before canvas paint', async () => {
  const ui = createMotionHarness({ retainFrame: true });
  const scroll = createScrollHandle();
  let offset!: ReturnType<typeof useAnimatedValue>;
  function Panel() {
    offset = useAnimatedValue(0);
    return (
      <View>
        <View style={{ width: 20, height: 20, translateX: offset, background: '#fff' }} />
        <ScrollArea label="Rows" style={viewport} scrollHandle={scroll} scrollValue={offset}>
          {content}
        </ScrollArea>
      </View>
    );
  }
  await ui.render(<Panel />);
  let run: Promise<unknown> | undefined;
  const unsubscribe = scroll.subscribe(() => {
    if (scroll.getSnapshot().offset === 40) offset.snapTo(17);
    else run = offset.animateTo(100, { type: 'timing', duration: 100, curve: 'linear' });
  });
  scroll.scrollTo(40);
  expect(nth(commands(ui.frame(), DrawOp.Rect), 0)[1]).toBe(40);
  expect(ui.root.frame().drawCalls).toBe(0);
  scroll.scrollTo(50);
  expect(nth(commands(ui.frame(), DrawOp.Rect), 0)[1]).toBe(50);
  expect(offset.isRunning).toBe(false);
  await expect(run).rejects.toMatchObject({ value: 50 });
  expect(ui.root.frame().drawCalls).toBe(0);
  unsubscribe();
  ui.destroy();
});

test('reconciling a subscriber write leaves unrelated animations active', async () => {
  const ui = createMotionHarness({ retainFrame: true });
  const scroll = createScrollHandle();
  let offset!: ReturnType<typeof useAnimatedValue>;
  let sibling!: ReturnType<typeof useAnimatedValue>;
  function Panel() {
    offset = useAnimatedValue(0);
    sibling = useAnimatedValue(0);
    return (
      <View>
        <View style={{ width: 20, height: 20, translateX: sibling, background: '#fff' }} />
        <ScrollArea label="Rows" style={viewport} scrollHandle={scroll} scrollValue={offset}>
          {content}
        </ScrollArea>
      </View>
    );
  }
  await ui.render(<Panel />);
  let moving: ReturnType<typeof sibling.animateTo> | undefined;
  const unsubscribe = scroll.subscribe(() => {
    offset.snapTo(17);
    moving = sibling.animateTo(100, { type: 'timing', duration: 100, curve: 'linear' });
  });
  scroll.scrollTo(40);
  ui.frame();
  expect(offset.value).toBe(40);
  expect(nth(commands(ui.advance(50), DrawOp.Rect), 0)[1]).toBe(50);
  expect(nth(commands(ui.advance(50), DrawOp.Rect), 0)[1]).toBe(100);
  await expect(present(moving, 'sibling animation')).resolves.toEqual({ value: 100, velocity: 0 });
  unsubscribe();
  ui.destroy();
});

test('only one scrolling region in the owning root may write to an animated value', async () => {
  const owner = createMotionHarness(),
    other = createMotionHarness();
  let value!: ReturnType<typeof useAnimatedValue>;
  function Source() {
    value = useAnimatedValue(0);
    return null;
  }
  await owner.render(<Source />);
  const region = (
    <ScrollArea label="Rows" style={viewport} scrollValue={value}>
      {content}
    </ScrollArea>
  );
  await expect(other.render(region)).rejects.toThrow(/live animated value from this root/);
  other.destroy();
  await expect(
    owner.render(
      <>
        <Source />
        {region}
        {region}
      </>,
    ),
  ).rejects.toThrow(/one scroll region/);
  owner.destroy();
});

test('a scrolling region takes over a running value even at an unchanged offset', async () => {
  const ui = createMotionHarness();
  let offset!: ReturnType<typeof useAnimatedValue>;
  function Panel() {
    offset = useAnimatedValue(0);
    return (
      <ScrollArea label="Rows" style={viewport} scrollValue={offset}>
        {content}
      </ScrollArea>
    );
  }
  await ui.render(<Panel />);
  const running = offset.animateTo(40, { type: 'timing', duration: 100, curve: 'linear' });
  ui.frame();
  await expect(running).rejects.toMatchObject({ value: 0 });
  expect(offset.isRunning).toBe(false);
  ui.advance(100);
  expect(offset.value).toBe(0);
  ui.destroy();
});

test('a host offset wakes scroll-linked transforms and excludes elastic overscroll', async () => {
  let y = 0;
  const presentation = new NativeScrollPresentation(
    () => {},
    () => y,
    (_id, next) => {
      y = next;
    },
  );
  const ui = createMotionHarness({ retainFrame: true, presentation });
  let value!: ReturnType<typeof useAnimatedValue>;
  function Panel() {
    value = useAnimatedValue(0);
    return (
      <View>
        <View style={{ width: 20, height: 20, translateX: value, background: '#fff' }} />
        <ScrollArea label="Rows" style={{ ...viewport, top: 50 }} scrollValue={value}>
          {content}
        </ScrollArea>
      </View>
    );
  }
  await ui.render(<Panel />);
  ui.advance(1);
  y = 32;
  expect(nth(commands(ui.advance(1), DrawOp.Rect), 0)[1]).toBe(32);
  expect(ui.root.frame().drawCalls).toBe(0);
  y = -16;
  ui.advance(1);
  expect(value.value).toBe(0);
  ui.destroy();
});
