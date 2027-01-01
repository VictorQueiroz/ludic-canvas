import { useLayoutEffect } from 'react';
import {
  createHeadlessHost,
  createPortableUI,
  RecordingRenderer,
  FontBook,
  View,
  DrawOp,
  DRAW_COMMAND_STRIDE,
  type PresentedTransforms,
  type UIPointerEvent,
  type UIWheelEvent,
} from '../../src/core.ts';
import { YogaLayout } from '../../src/wasm/layout.ts';
import { RangeReader, RangeWriter } from '../../src/runtime/engine/ranges.ts';
import { presentedLayers } from '../../src/runtime/engine/presented.ts';
import { capable, nth } from './narrow.ts';

export async function presentedProbe(yoga: Uint8Array, candidate: boolean) {
  const layout = await YogaLayout.load(yoga);
  const renderer = new RecordingRenderer({ version: 2 });
  const host = createHeadlessHost({ width: 200, height: 150 });
  let visible: PresentedTransforms = {};
  Object.assign(host, { presentedTransforms: () => visible });
  const errors: unknown[] = [];
  const ui = createPortableUI({ host, renderer, layout, fonts: new FontBook(), onError: (e) => errors.push(e) });
  const trace: unknown[][] = [];
  let owner = '';
  const release = host.releasePointer;
  host.releasePointer = (id) => {
    release(id);
    if (host.hasPointerCapture(id)) throw new Error('Capture survived release');
    trace.push(['release', owner]);
  };
  function target(id: string) {
    const record = (kind: string) => (e: UIPointerEvent | UIWheelEvent) => {
      if (kind === 'down') owner = id;
      trace.push([
        kind,
        id,
        e.localX,
        e.localY,
        e.shiftKey,
        e.ctrlKey,
        e.altKey,
        e.metaKey,
        'velocityX' in e ? e.velocityX : 0,
        'velocityY' in e ? e.velocityY : 0,
      ]);
    };
    return (
      <View
        key={id}
        exit={id === 'b' ? { opacity: 0, duration: 0 } : undefined}
        modal={id === 'modal'}
        style={{ position: 'absolute', width: 40, height: 40, background: '#123' }}
        onHover={(v) => {
          trace.push(['hover', id, v]);
        }}
        onPointerDown={record('down')}
        onPointerMove={record('move')}
        onPointerUp={record('up')}
        onWheel={record('wheel')}
        onPointerCancel={record('cancel')}
      />
    );
  }
  function Scene({ ready, order }: { ready: () => void; order: string[] }) {
    useLayoutEffect(ready, [ready]);
    return (
      <View layer style={{ width: 30, height: 30, overflow: 'hidden', background: '#fff' }}>
        <View layer style={{ width: 40, height: 40, flexShrink: 0 }}>
          {order.map(target)}
        </View>
      </View>
    );
  }
  async function render(...order: string[]) {
    await new Promise<void>((ready) => ui.render(<Scene ready={ready} order={order} />));
    ui.frame();
  }
  try {
    await render('b', 'a');
    const ids: number[] = [];
    const commands = renderer.frame.commands;
    for (let i = 0; i < commands.length; i += DRAW_COMMAND_STRIDE)
      if (commands[i] === DrawOp.LayerOpen) ids.push(nth(commands, i + 1));
    if (ids.length !== 2) throw new Error('Expected parent and child layer');
    const writer = new RangeWriter(1),
      reader = new RangeReader(1);
    const scene = capable(new RecordingRenderer({ version: 2 }), 'openLayer', 'closeLayer');
    function place(x: number, axis = 1) {
      const layer = {
        x,
        y: 10,
        w: 30,
        h: 30,
        scaleX: 2,
        scaleY: 2,
        anchorX: 0,
        anchorY: 0,
        translateX: 0,
        translateY: 0,
        rotation: 0,
        opacity: 1,
        cornerRadius: 0,
        clip: true,
      };
      scene.begin(200, 150, 0);
      scene.openLayer(nth(ids, 0), layer);
      scene.openLayer(nth(ids, 1), { ...layer, x: 5, y: 5, w: 40, h: 40, scaleX: axis, scaleY: 1 });
      scene.rect(0, 0, 40, 40, [1, 0, 0, 1]);
      scene.closeLayer();
      scene.closeLayer();
      scene.end();
      if (!candidate) {
        visible = { [nth(ids, 0)]: [2, 0, 0, 2, x, 10], [nth(ids, 1)]: [2 * axis, 0, 0, 2, x + 10, 20] };
        return;
      }
      const bytes = writer.stage(scene.frame, 1, new Map());
      writer.acknowledge(
        reader.accept(bytes, new Map(), (frame) => {
          visible = presentedLayers(frame, 1);
        }),
      );
    }
    const pointer = {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      shiftKey: true,
      ctrlKey: false,
      altKey: true,
      metaKey: false,
      x: 38,
      y: 26,
    };
    const wheel = (x: number) =>
      host.dispatch({ ...pointer, type: 'wheel', x, deltaX: 0, deltaY: 1, deltaZ: 0, deltaMode: 0 });
    const down = (timeStamp: number) => {
      host.dispatch({ ...pointer, type: 'pointerdown', timeStamp });
      if (host.hasPointerCapture(1) === false) throw new Error('Missing capture');
    };
    place(20);
    ui.frame();
    host.dispatch({ ...pointer, type: 'pointermove', buttons: 0, timeStamp: 0 });
    place(100);
    ui.frame();
    place(20);
    ui.frame();
    wheel(95);
    wheel(38);
    down(10);
    for (const t of [20, 30, 40]) host.dispatch({ ...pointer, type: 'pointermove', x: 38 + 2 * t, timeStamp: t });
    place(20, 0);
    ui.frame();
    const placement = trace.splice(0);
    place(20);
    ui.frame();
    // 16 by 8 screen pixels every 1/64 second gives exact binary velocity samples.
    down(100);
    host.dispatch({
      ...pointer,
      type: 'pointermove',
      timeStamp: 115.625,
      x: 54,
      y: 34,
      shiftKey: false,
      ctrlKey: true,
      metaKey: false,
    });
    const up = { ...pointer, type: 'pointerup', buttons: 0 } as const;
    host.dispatch({ ...up, timeStamp: 131.25, x: 70, y: 42, ctrlKey: true, altKey: false, metaKey: true });
    down(140);
    host.dispatch({ ...up, timeStamp: 150 });
    const motion = trace.splice(0);
    await render('a', 'b');
    wheel(38);
    const overlap = trace.splice(0);
    // Direct removal: an instant exit still receives cancel; destruction below does not.
    down(160);
    await render('a');
    const finishCancelled = (timeStamp: number) => {
      if (host.hasPointerCapture(1)) throw new Error('Capture survived cancellation');
      host.dispatch({ ...up, timeStamp });
    };
    finishCancelled(170);
    const removal = trace.splice(0);
    down(180);
    // Paint the modal behind the background to isolate scope from paint order.
    await render('modal', 'a');
    wheel(38);
    await render('a');
    finishCancelled(190);
    const modal = trace.splice(0);
    await render('c', 'a');
    down(200);
    await render('c');
    finishCancelled(210);
    const destroyed = trace.splice(0);
    if (errors.length) throw errors[0];
    return { placement, motion, overlap, removal, modal, destroyed };
  } finally {
    ui.destroy();
  }
}
