import { useLayoutEffect, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { createHeadlessHost, createPortableUI, RecordingRenderer, FontBook, View } from '../src/core.ts';
import { FixedLayout } from './support/fixed-layout.ts';
import { present } from '../src/present.ts';

it('delivers one deferred layout group, isolates throws and drops work after disposal', async () => {
  const events: string[] = [];
  const queued: (() => void)[] = [];
  const host = createHeadlessHost({ width: 300, height: 200 });
  host.scheduler.microtask = (cb) => queued.push(cb);
  const ui = createPortableUI({
    host,
    layout: new FixedLayout(),
    renderer: new RecordingRenderer(),
    fonts: new FontBook(),
    onError: (e) => events.push(String(e)),
  });
  let mounted = 0;
  function Panel() {
    const [width, setWidth] = useState(10);
    useLayoutEffect(() => {
      mounted = width;
    }, [width]);
    return (
      <>
        <View
          style={{ width, height: 10 }}
          onLayout={(box) => {
            events.push('layout ' + box.width);
            setWidth(20);
          }}
        />
        <View
          style={{ width, height: 10 }}
          onLayout={() => {
            throw new Error('test failure');
          }}
        />
        <View style={{ width, height: 10 }} onLayout={() => events.push('last')} />
      </>
    );
  }
  ui.render(<Panel />);
  await vi.waitFor(() => expect(mounted).toBe(10));
  ui.frame();
  expect(events).toEqual([]);
  expect(queued).toHaveLength(1);
  present(queued.shift(), 'shift()')();
  expect(events).toEqual(['layout 10', 'Error: test failure', 'last']);
  await vi.waitFor(() => expect(mounted).toBe(20));
  ui.frame();
  expect(queued).toHaveLength(1);
  ui.destroy();
  present(queued.shift(), 'shift()')();
  expect(events).toHaveLength(3);
  expect(queued).toHaveLength(0);
});
