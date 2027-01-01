import { test } from '@playwright/test';

test('temporary: what goes on in a worker while the page is blocked', async ({ page }) => {
  await page.goto('/tests/browser/compositor/');
  await page.waitForFunction(() => 'worker' in window);
  const raw = await page.evaluate(async () => {
    const code = `
      const log = []; const now = () => performance.now() + performance.timeOrigin;
      let gl;
      onmessage = ({ data }) => {
        log.push(['message ' + (data.name ?? 'canvas'), now()]);
        if (data.canvas) { gl = data.canvas.getContext('webgl2'); const r = gl?.getExtension('WEBGL_debug_renderer_info'); log.push(['gl ' + (gl ? gl.getParameter(r ? r.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : 'none'), now()]); }
        if (data.name === 'end') postMessage(log);
      };
      const frame = () => { const a = now(); if (gl) { gl.clearColor(Math.random(), 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); } log.push(['frame', a, now()]); requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
      const tick = () => { log.push(['timer', now()]); setTimeout(tick, 50); };
      tick();`;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const block = (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end);
    };
    const results: unknown[] = [];
    for (const drawing of [false, true]) {
      const worker = new Worker(URL.createObjectURL(new Blob([code])));
      await wait(500);
      if (drawing) {
        const canvas = document.createElement('canvas');
        document.body.append(canvas);
        const offscreen = canvas.transferControlToOffscreen();
        worker.postMessage({ canvas: offscreen }, [offscreen]);
        await wait(500);
      }
      const done = new Promise((resolve) => (worker.onmessage = ({ data }) => resolve(data)));
      const start = performance.now() + performance.timeOrigin;
      worker.postMessage({ name: 'start' });
      block(500);
      worker.postMessage({ name: 'end' });
      const log: unknown = await done;
      worker.terminate();
      results.push(
        Array.isArray(log) &&
          log
            .filter((entry) => entry[0].startsWith('gl') || entry[1] > start - 60)
            .map(([name, ...times]) => `${name}@${times.map((time: number) => Math.round(time - start)).join('-')}`)
            .join(' '),
      );
    }
    return results;
  });
  console.log('PROBE raw', JSON.stringify(raw, undefined, 1));
  const real = await page.evaluate(async () => {
    const { worker } = window;
    const result = await worker.connect();
    const runs: unknown[] = [];
    for (const settle of [0, 1000]) {
      worker.frames.length = 0;
      worker.commit();
      await new Promise((resolve) => setTimeout(resolve, settle));
      const start = worker.now();
      const move = (target: number, id: number) =>
        worker.commit({
          x: target,
          animations: [
            {
              ...{ layer: 7, property: 'translateX', from: 0, target, id },
              spec: { type: 'spring', response: 600, dampingFraction: 1 },
            },
          ],
        });
      move(settle ? 40 : 150, 1 + settle);
      worker.block(500);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      runs.push(worker.frames.map(({ time, at }) => `${Math.round(time - start)}-${Math.round(at - start)}`).join(' '));
    }
    return { result, runs, log: worker.log };
  });
  console.log('PROBE real', JSON.stringify(real, undefined, 1));
});
