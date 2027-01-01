import { useLayoutEffect } from 'react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { DocsPage } from '../docs/canvas/page.tsx';
import { DocsStore } from '../docs/canvas/store.ts';
import { AnimatedValue } from '../src/runtime/motion/animated-value.ts';
import { DrawOp } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';

vi.mock('ludic-canvas', () => import('../src/core.ts'));

test('scroll during surface removal is retained for the next page', async () => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const store = new DocsStore();
  store.page = { width: 320, height: 200, header: undefined, aside: undefined, main: undefined, footer: undefined };
  const page = <DocsPage store={store} settled={() => {}} />;
  function Fallback() {
    // After removal, but before passive effect cleanup.
    useLayoutEffect(() => store.scrollTo({ page: 30 }), []);
    return null;
  }
  await ui.render(page);
  const snap = vi.spyOn(AnimatedValue.prototype, 'snapTo');
  onTestFinished(() => {
    snap.mockRestore();
  });
  await ui.render(<Fallback />);
  expect(snap).not.toHaveBeenCalled();
  await ui.render(page);
  expect(snap).toHaveBeenCalledWith(-30);
});

test('scrolling does not paint the page color over a canvas already cleared to it', async () => {
  const ui = createMotionHarness({ width: 320, height: 200 });
  onTestFinished(ui.destroy);
  const store = new DocsStore();
  store.page = { width: 320, height: 200, header: undefined, aside: undefined, main: undefined, footer: undefined };
  await ui.render(<DocsPage store={store} settled={() => {}} />);
  store.scrollTo({ page: 30 });
  expect(commands(ui.at(100), DrawOp.Rect)).toEqual([]);
});

test('the documentation lifetime ends on final page exit, not on entry to the back-forward cache', async () => {
  const window = new EventTarget();
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  onTestFinished(() => {
    vi.doUnmock('../docs/canvas/surface.tsx');
    vi.unstubAllGlobals();
  });
  const mountSurface = vi.fn(async (_signal: AbortSignal) => ({ pause() {}, resume() {} }));
  vi.doMock('../docs/canvas/surface.tsx', () => ({ mountSurface }));
  const { startDocs } = await import('../docs/canvas/index.ts');
  await startDocs();
  const signal = mountSurface.mock.calls[0]?.[0];
  window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
  expect(signal?.aborted).toBe(false);
  window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
  expect(signal?.aborted).toBe(true);
});
