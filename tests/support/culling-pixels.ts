import { UiBatch } from '../../src/gfx/batch.ts';
import { FontBook } from '../../src/gfx/font.ts';
import { HostNode, type Box } from '../../src/runtime/nodes.ts';
import { Painter } from '../../src/runtime/paint.ts';
import type { AnyProps } from '../../src/runtime/types.ts';
import { FixedLayout } from './fixed-layout.ts';
import { present } from '../../src/present.ts';

export function cullingPixels() {
  const canvas = document.createElement('canvas');
  canvas.width = 200;
  canvas.height = 150;
  const gl = present(canvas.getContext('webgl'), 'WebGL context');
  gl.viewport(0, 0, 200, 150);
  const batch = new UiBatch(gl);
  function scene(disableCulling: boolean) {
    const painter = new Painter(),
      fonts = new FontBook();
    const ctx = {
      layout: new FixedLayout(),
      fonts,
      textScale: 1,
      invalidate() {},
      scheduler: {
        now: () => 0,
        microtask: queueMicrotask,
        requestFrame: requestAnimationFrame,
        cancelFrame: cancelAnimationFrame,
      },
    };
    function add(parent: HostNode | undefined, box: Box, props: AnyProps) {
      const n = new HostNode('view', props, ctx);
      n.box = box;
      parent?.append(n);
      return n;
    }
    const root = add(undefined, { x: 0, y: 0, w: 160, h: 120 }, {});
    const mask = add(root, { x: 4.5, y: 5.75, w: 122, h: 80 }, { style: { overflow: 'hidden' } });
    const list = add(mask, { x: 3.25, y: 3.5, w: 120, h: 90 }, { style: { overflow: 'scroll' } });
    for (let i = 0; i < 256; i++) {
      const row = add(
        list,
        { x: 0, y: i * 20, w: 100, h: 19 },
        {
          focusable: true,
          onPress() {},
          style: {
            background: i % 2 ? '#277189' : '#856023',
            borderRadius: 3,
            glow: { color: '#ff0080', spread: 4, offsetY: 1 },
          },
        },
      );
      if (i === 9) add(row, { x: 100, y: -150, w: 32, h: 40 }, { style: { background: '#66ddaa' } });
    }
    list.contentHeight = 5120;
    const animated = add(list, { x: 1, y: 100, w: 16, h: 20 }, { style: { background: '#ffe800' }, transition: 100 });
    return (offset: number, now: number) => {
      if (now === 20) animated.update({ style: { background: '#ffe800', translateY: -80 }, transition: 100 });
      list.scrollY = offset;
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      batch.begin(200, 150, now / 1000);
      try {
        painter.paint(root, {
          batch,
          disableCulling,
          fonts,
          textures: { get: () => undefined },
          dpr: 1.25,
          now,
          time: now / 1000,
          dt: 0.016,
          focusRing: '#fff',
          textColor: '#fff',
          emphasisColor: '#fff',
          reducedMotion: false,
        });
      } finally {
        batch.end();
      }
      const pixels = new Uint8Array(200 * 150 * 4);
      gl.readPixels(0, 0, 200, 150, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (gl.getError() !== gl.NO_ERROR || !pixels.some(Boolean)) throw new Error('Missing pixels');
      return { pixels, hits: painter.hitList.map((n) => n.id), quads: batch.submittedQuads, calls: batch.drawCalls };
    };
  }
  const optimized = scene(false),
    full = scene(true);
  try {
    return [0, 0, 0, 17.5, 25.25, 41, 2520, 5010].map((offset, i) => {
      const a = optimized(offset, i * 20),
        b = full(offset, i * 20);
      if (!a.pixels.every((v, i) => v === b.pixels[i])) throw new Error('Pixel mismatch at ' + offset);
      if (a.hits.length !== b.hits.length || !a.hits.every((v, i) => v === b.hits[i]))
        throw new Error('Hit order at ' + offset);
      return [a.quads, b.quads, a.calls, b.calls];
    });
  } finally {
    batch.dispose();
  }
}
