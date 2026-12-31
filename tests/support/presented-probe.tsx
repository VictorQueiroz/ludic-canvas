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
  const record = (kind: string) => (e: { localX: number; localY: number; shiftKey?: boolean; velocityX?: number }) => {
    trace.push([kind, e.localX, e.localY, e.shiftKey, e.velocityX ?? 0]);
  };
  function Scene({ ready, show }: { ready: () => void; show: boolean }) {
    useLayoutEffect(ready, [ready]);
    return (
      <View layer style={{ width: 30, height: 30, overflow: 'hidden', background: '#fff' }}>
        {show && (
          <View
            layer
            style={{ width: 40, height: 40, flexShrink: 0, background: '#123' }}
            onHover={(v) => {
              trace.push(['hover', v]);
            }}
            onPointerDown={record('down')}
            onPointerMove={record('move')}
            onWheel={record('wheel')}
            onPointerCancel={record('cancel')}
          />
        )}
      </View>
    );
  }
  const render = (show: boolean) => new Promise<void>((ready) => ui.render(<Scene ready={ready} show={show} />));
  try {
    await render(true);
    ui.frame();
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
      altKey: false,
      metaKey: false,
      x: 38,
      y: 26,
    };
    place(20);
    ui.frame();
    host.dispatch({ ...pointer, type: 'pointermove', buttons: 0, timeStamp: 0 });
    place(100);
    ui.frame();
    place(20);
    ui.frame();
    for (const x of [95, 38])
      host.dispatch({ ...pointer, type: 'wheel', x, deltaX: 0, deltaY: 1, deltaZ: 0, deltaMode: 0 });
    host.dispatch({ ...pointer, type: 'pointerdown', timeStamp: 10 });
    for (const t of [20, 30, 40]) host.dispatch({ ...pointer, type: 'pointermove', x: 38 + 2 * t, timeStamp: t });
    place(20, 0);
    ui.frame();
    await render(false);
    ui.frame();
    if (host.hasPointerCapture(1)) throw new Error('Capture survived removal');
    if (errors.length) throw errors[0];
    return trace;
  } finally {
    ui.destroy();
  }
}
